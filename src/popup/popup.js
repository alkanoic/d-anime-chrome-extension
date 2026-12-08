const WEEKDAY_ORDER = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const WEEKDAY_LABEL = {
  mon: "月曜",
  tue: "火曜",
  wed: "水曜",
  thu: "木曜",
  fri: "金曜",
  sat: "土曜",
  sun: "日曜"
};

let selectedWorks = {};
let detectedWorks = [];
let isTargetPage = false;
let loadFailed = false;

function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "text") {
      node.textContent = value;
    } else if (key === "class") {
      node.className = value;
    } else if (value === undefined || value === null) {
      continue;
    } else if (key.startsWith("data-") || key.includes("-")) {
      node.setAttribute(key, value);
    } else if (key in node) {
      node[key] = value;
    } else {
      node.setAttribute(key, value);
    }
  }
  for (const child of children) {
    if (child === undefined || child === null) {
      continue;
    }
    node.append(child);
  }
  return node;
}

function empty(text) {
  return h("p", { class: "empty", text });
}

function pageCheckBadge() {
  return h("span", {
    class: "page-check-badge",
    title: "dアニメストアで視聴済み（再生すると付くチェック）",
    text: "✓ チェック済み"
  });
}

function titleLine(titleNode, work) {
  return h("span", { class: "title-line" }, [
    titleNode,
    work.pageChecked ? pageCheckBadge() : null
  ]);
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function timeToMinutes(time) {
  const parts = time.split(":");
  return Number(parts[0]) * 60 + Number(parts[1] || 0);
}

function formatDate(dateStr) {
  if (!dateStr) {
    return "不明";
  }
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return dateStr;
  }
  return `${Number(match[2])}月${Number(match[3])}日`;
}

function isAnimestoreUrl(url) {
  return /^https:\/\/animestore\.docomo\.ne\.jp\//.test(url || "");
}

function getJstDateString() {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const parts = {};
  for (const part of formatter.formatToParts(new Date())) {
    parts[part.type] = part.value;
  }
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function groupWorks(works) {
  const map = new Map();
  for (const work of works) {
    const key = `${work.groupWeekday}|${work.displayTime}`;
    if (!map.has(key)) {
      map.set(key, {
        groupWeekday: work.groupWeekday,
        displayTime: work.displayTime,
        items: []
      });
    }
    map.get(key).items.push(work);
  }
  const groups = [...map.values()];
  groups.sort((a, b) => {
    const wa = WEEKDAY_ORDER.indexOf(a.groupWeekday);
    const wb = WEEKDAY_ORDER.indexOf(b.groupWeekday);
    if (wa !== wb) {
      return wa - wb;
    }
    return timeToMinutes(a.displayTime) - timeToMinutes(b.displayTime);
  });
  for (const group of groups) {
    group.items.sort((a, b) => a.title.localeCompare(b.title, "ja"));
  }
  return groups;
}

function groupLabel(group) {
  const label = WEEKDAY_LABEL[group.groupWeekday] || group.groupWeekday;
  return `${label} ${group.displayTime}`;
}

async function getSelected() {
  const stored = await chrome.storage.local.get("selectedWorks");
  return stored.selectedWorks && typeof stored.selectedWorks === "object"
    ? stored.selectedWorks
    : {};
}

async function persistSelected() {
  await chrome.storage.local.set({ selectedWorks });
  try {
    await chrome.runtime.sendMessage({ type: "REBUILD" });
  } catch (error) {
    void error;
  }
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

async function fetchDetected() {
  detectedWorks = [];
  loadFailed = false;
  isTargetPage = false;

  const tab = await getActiveTab();
  if (!tab || !tab.id || !isAnimestoreUrl(tab.url)) {
    return;
  }

  isTargetPage = true;

  try {
    const response = await chrome.tabs.sendMessage(tab.id, { type: "GET_WORKS" });
    detectedWorks = response && Array.isArray(response.works) ? response.works : [];
    return;
  } catch (error) {
    void error;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["src/content/content.js"]
    });
    const response = await chrome.tabs.sendMessage(tab.id, { type: "GET_WORKS" });
    detectedWorks = response && Array.isArray(response.works) ? response.works : [];
  } catch (error) {
    void error;
    loadFailed = true;
  }
}

async function syncLastSeen() {
  if (!detectedWorks.length) {
    return;
  }
  const today = getJstDateString();
  const detectedById = new Map(
    detectedWorks.map((work) => [work.workId, work])
  );
  let changed = false;
  for (const [id, work] of Object.entries(selectedWorks)) {
    const detected = detectedById.get(id);
    if (!detected) {
      continue;
    }
    const pageChecked = Boolean(detected.pageChecked);
    if (work.lastSeenDate !== today || Boolean(work.pageChecked) !== pageChecked) {
      selectedWorks[id] = { ...work, lastSeenDate: today, pageChecked };
      changed = true;
    }
  }
  if (changed) {
    await chrome.storage.local.set({ selectedWorks });
  }
}

function toggleWork(work, checked) {
  if (checked) {
    const existing = selectedWorks[work.workId];
    selectedWorks[work.workId] = {
      ...work,
      addedAt: existing && existing.addedAt ? existing.addedAt : Date.now(),
      lastSeenDate: getJstDateString(),
      lastNotifiedDate: existing && existing.lastNotifiedDate ? existing.lastNotifiedDate : null
    };
  } else {
    delete selectedWorks[work.workId];
  }
  persistSelected();
  renderAll();
}

function renderAll() {
  renderDetected();
  renderSelected();
  renderStale();
}

function renderDetected() {
  const container = document.getElementById("detected");
  const status = document.getElementById("page-status");
  container.textContent = "";
  status.textContent = "";

  if (!isTargetPage) {
    status.textContent = "対象外";
    container.append(empty("dアニメストアのページを開いてください。"));
    return;
  }

  if (loadFailed) {
    status.textContent = "取得失敗";
    container.append(empty("作品情報を取得できませんでした。再読込してください。"));
    return;
  }

  if (!detectedWorks.length) {
    status.textContent = "0作品";
    container.append(empty("配信スケジュール付きの作品が見つかりません。ラインナップページで再読込してください。"));
    return;
  }

  const unregistered = detectedWorks.filter(
    (work) => !Object.prototype.hasOwnProperty.call(selectedWorks, work.workId)
  );
  status.textContent = `${unregistered.length}作品`;

  if (!unregistered.length) {
    container.append(empty("未登録の作品はありません。"));
    return;
  }

  for (const group of groupWorks(unregistered)) {
    const groupEl = h("div", { class: "group" }, [
      h("div", { class: "group-label", text: groupLabel(group) })
    ]);
    for (const work of group.items) {
      groupEl.append(makeDetectedRow(work));
    }
    container.append(groupEl);
  }
}

function makeDetectedRow(work) {
  const checkbox = h("input", { type: "checkbox", class: "work-check" });
  checkbox.addEventListener("change", () => {
    if (checkbox.checked) {
      toggleWork(work, true);
    }
  });

  const thumb = h("img", { class: "thumb", alt: "", loading: "lazy" });
  if (work.image) {
    thumb.src = work.image;
    thumb.addEventListener("error", () => {
      thumb.style.visibility = "hidden";
    });
  }

  const metaText = work.startDate
    ? `配信開始 ${formatDate(work.startDate)}`
    : "配信開始日 不明";

  const text = h("span", { class: "work-text" }, [
    titleLine(h("span", { class: "work-title", text: work.title }), work),
    h("span", { class: "work-meta", text: metaText })
  ]);

  const row = h("label", { class: "work-row" }, [checkbox, thumb, text]);
  return row;
}

function renderSelected() {
  const container = document.getElementById("selected");
  const count = document.getElementById("selected-count");
  container.textContent = "";

  const allWorks = Object.values(selectedWorks);
  const onLineup = isTargetPage && detectedWorks.length > 0;
  count.textContent = allWorks.length ? `${allWorks.length}作品` : "";

  let works = allWorks;
  if (onLineup) {
    const detectedIds = new Set(detectedWorks.map((work) => work.workId));
    works = allWorks.filter((work) => detectedIds.has(work.workId));
  }

  if (!works.length) {
    const message = onLineup
      ? "このページに登録中の作品はありません。"
      : "登録された作品はありません。";
    container.append(empty(message));
    return;
  }

  for (const group of groupWorks(works)) {
    const groupEl = h("div", { class: "group" }, [
      h("div", { class: "group-label", text: groupLabel(group) })
    ]);

    for (const work of group.items) {
      const link = h("a", {
        class: "sel-title",
        href: work.url,
        target: "_blank",
        rel: "noopener noreferrer",
        text: work.title
      });

      const metaText = work.startDate
        ? `配信開始 ${formatDate(work.startDate)}`
        : "配信開始日 不明";

      const remove = h("button", { type: "button", class: "btn-remove", text: "解除" });
      remove.addEventListener("click", () => {
        delete selectedWorks[work.workId];
        persistSelected();
        renderAll();
      });

      groupEl.append(
        h("div", { class: "sel-row" }, [
          h("div", { class: "sel-text" }, [
            titleLine(link, work),
            h("span", { class: "work-meta", text: metaText })
          ]),
          remove
        ])
      );
    }

    container.append(groupEl);
  }
}

function renderStale() {
  const block = document.getElementById("stale-area");
  const container = document.getElementById("stale");
  container.textContent = "";

  if (!isTargetPage || !detectedWorks.length) {
    block.hidden = true;
    return;
  }

  const detectedIds = new Set(detectedWorks.map((work) => work.workId));
  const stale = Object.values(selectedWorks).filter(
    (work) => !detectedIds.has(work.workId)
  );

  if (!stale.length) {
    block.hidden = true;
    return;
  }

  block.hidden = false;
  container.append(
    h("p", {
      class: "hint",
      text: "今開いているラインナップに表示されていない登録作品です。シーズン終了などの整理に使えます。別シーズンのページを開いている場合は他の作品も含まれます。"
    })
  );

  for (const group of groupWorks(stale)) {
    const groupEl = h("div", { class: "group" }, [
      h("div", { class: "group-label", text: groupLabel(group) })
    ]);

    for (const work of group.items) {
      const title = h("span", { class: "work-title", text: work.title });
      const metaText = work.lastSeenDate
        ? `最終確認 ${formatDate(work.lastSeenDate)}`
        : "最終確認 未確認";

      const remove = h("button", { type: "button", class: "btn-remove", text: "解除" });
      remove.addEventListener("click", () => {
        delete selectedWorks[work.workId];
        persistSelected();
        renderAll();
      });

      groupEl.append(
        h("div", { class: "sel-row" }, [
          h("div", { class: "sel-text" }, [
            titleLine(title, work),
            h("span", { class: "work-meta", text: metaText })
          ]),
          remove
        ])
      );
    }

    container.append(groupEl);
  }
}

function clearStale() {
  if (!isTargetPage || !detectedWorks.length) {
    return;
  }
  const detectedIds = new Set(detectedWorks.map((work) => work.workId));
  const staleIds = Object.values(selectedWorks)
    .filter((work) => !detectedIds.has(work.workId))
    .map((work) => work.workId);
  if (!staleIds.length) {
    return;
  }
  if (!window.confirm(`${staleIds.length}作品の登録を解除します。よろしいですか？`)) {
    return;
  }
  for (const id of staleIds) {
    delete selectedWorks[id];
  }
  persistSelected();
  renderAll();
}

let toastTimer = null;

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.hidden = false;
  if (toastTimer) {
    clearTimeout(toastTimer);
  }
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 2000);
}

async function refresh() {
  selectedWorks = await getSelected();
  await fetchDetected();
  await syncLastSeen();
  renderAll();
}

async function onTestNotify() {
  try {
    const response = await chrome.runtime.sendMessage({ type: "TEST_NOTIFY" });
    if (response && response.ok) {
      showToast("テスト通知を送信しました");
    } else {
      showToast("テスト通知に失敗しました");
    }
  } catch (error) {
    void error;
    showToast("テスト通知に失敗しました");
  }
}

document.getElementById("refresh").addEventListener("click", async () => {
  document.getElementById("detected").replaceChildren(empty("読み込み中..."));
  await refresh();
});

document.getElementById("test-notify").addEventListener("click", onTestNotify);
document.getElementById("stale-clear").addEventListener("click", clearStale);

refresh().catch((error) => {
  void error;
  document.getElementById("detected").replaceChildren(empty("読み込みに失敗しました。"));
});
