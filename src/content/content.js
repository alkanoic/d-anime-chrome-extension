(() => {
  if (window.__danimeNotifierInjected) {
    return;
  }
  window.__danimeNotifierInjected = true;

  const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const WEEKDAY_INDEX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  const pad = (n) => String(n).padStart(2, "0");

  let selectedCache = {};
  let applyScheduled = false;

  function getText(el) {
    return el ? (el.textContent || "").trim() : "";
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

  function parseStartDate(text) {
    const match = text.match(/(\d{1,2})月(\d{1,2})日/);
    if (!match) {
      return null;
    }
    const month = Number(match[1]);
    const day = Number(match[2]);
    if (month < 1 || month > 12 || day < 1 || day > 31) {
      return null;
    }
    const now = new Date();
    let year = now.getFullYear();
    const candidate = new Date(year, month - 1, day);
    const diff = candidate.getTime() - now.getTime();
    const half = 183 * 24 * 60 * 60 * 1000;
    if (diff > half) {
      year -= 1;
    } else if (-diff > half) {
      year += 1;
    }
    return `${year}-${pad(month)}-${pad(day)}`;
  }

  function resolveUrl(anchor, workId) {
    if (anchor) {
      const raw = anchor.getAttribute("href") || "";
      if (raw && !raw.startsWith("#") && !raw.startsWith("javascript:")) {
        return anchor.href;
      }
      const idMatch = raw.match(/workId=([^&]+)/);
      if (idMatch) {
        return `https://animestore.docomo.ne.jp/animestore/ci_pc?workId=${idMatch[1]}`;
      }
    }
    return `https://animestore.docomo.ne.jp/animestore/ci_pc?workId=${workId}`;
  }

  function parseItem(el) {
    const workId = el.getAttribute("data-workid");
    if (!workId) {
      return null;
    }

    const wrapper = el.closest(".itemWrapper");
    if (!wrapper) {
      return null;
    }

    let groupWeekday = null;
    for (const weekday of WEEKDAYS) {
      if (wrapper.classList.contains(weekday)) {
        groupWeekday = weekday;
        break;
      }
    }
    if (!groupWeekday) {
      return null;
    }

    const timeText = getText(el.querySelector(".workMainText"));
    const timeMatch = timeText.match(/^(\d{1,2}):(\d{2})$/);
    if (!timeMatch) {
      return null;
    }

    const displayHour = Number(timeMatch[1]);
    const displayMinute = Number(timeMatch[2]);
    if (displayHour > 27 || displayMinute > 59) {
      return null;
    }

    const title = getText(el.querySelector(".newTVtitle span")) ||
      getText(el.querySelector(".newTVtitle")) ||
      `作品 ${workId}`;

    const anchor = el.querySelector("section.newTVContainer > a[href]") ||
      el.querySelector("a[href]");
    const imgEl = el.querySelector("img[data-src]") || el.querySelector("img");
    const image = imgEl
      ? imgEl.getAttribute("data-src") || imgEl.getAttribute("src") || ""
      : "";

    const pageChecked = el.classList.contains("displayCheckIcon") ||
      Boolean(el.querySelector(".iconTextComplete"));

    const dayOffset = Math.floor(displayHour / 24);
    const airHour = displayHour % 24;
    const airWeekday = (WEEKDAY_INDEX[groupWeekday] + dayOffset) % 7;

    return {
      workId,
      title,
      url: resolveUrl(anchor, workId),
      image,
      groupWeekday,
      displayTime: `${pad(displayHour)}:${pad(displayMinute)}`,
      airWeekday,
      airHour,
      airMinute: displayMinute,
      startDate: parseStartDate(getText(el.querySelector(".streamingDate"))),
      pageChecked
    };
  }

  function collect() {
    const nodes = document.querySelectorAll(".itemModule[data-workid]");
    const seen = new Set();
    const items = [];
    nodes.forEach((el) => {
      const work = parseItem(el);
      if (!work || seen.has(work.workId)) {
        return;
      }
      seen.add(work.workId);
      items.push({ el, work });
    });
    return items;
  }

  function scan() {
    return collect().map((item) => item.work);
  }

  function isSelected(workId) {
    return Object.prototype.hasOwnProperty.call(selectedCache, workId);
  }

  async function loadSelected() {
    try {
      const stored = await chrome.storage.local.get("selectedWorks");
      selectedCache = stored.selectedWorks && typeof stored.selectedWorks === "object"
        ? stored.selectedWorks
        : {};
    } catch (error) {
      void error;
      selectedCache = {};
    }
  }

  function createToggle() {
    const row = document.createElement("div");
    row.className = "danime-notify-row";

    const label = document.createElement("label");
    label.className = "danime-notify-toggle";
    label.title = "この作品の配信通知をON/OFF";

    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "danime-notify-toggle__input";

    const box = document.createElement("span");
    box.className = "danime-notify-toggle__box";
    box.setAttribute("aria-hidden", "true");

    const text = document.createElement("span");
    text.className = "danime-notify-toggle__text";
    text.textContent = "通知";

    label.append(input, box, text);
    row.append(label);

    row.addEventListener("click", (event) => {
      event.stopPropagation();
    });
    return { row, label, input };
  }

  async function setNotification(work, enabled) {
    const stored = await chrome.storage.local.get("selectedWorks");
    const selected = stored.selectedWorks && typeof stored.selectedWorks === "object"
      ? { ...stored.selectedWorks }
      : {};

    if (enabled) {
      const existing = selected[work.workId];
      selected[work.workId] = {
        ...work,
        addedAt: existing && existing.addedAt ? existing.addedAt : Date.now(),
        lastSeenDate: getJstDateString(),
        lastNotifiedDate: existing && existing.lastNotifiedDate
          ? existing.lastNotifiedDate
          : null
      };
    } else {
      delete selected[work.workId];
    }

    await chrome.storage.local.set({ selectedWorks: selected });
    selectedCache = selected;
    applyToggles();

    try {
      await chrome.runtime.sendMessage({ type: "REBUILD" });
    } catch (error) {
      void error;
    }
  }

  async function onToggleChange(workId, input, toggle) {
    const enabled = input.checked;
    toggle.classList.toggle("is-on", enabled);

    const found = collect().find((item) => item.work.workId === workId);
    if (!found) {
      input.checked = !enabled;
      toggle.classList.toggle("is-on", !enabled);
      return;
    }

    await setNotification(found.work, enabled);
  }

  function applyToggles() {
    for (const { el, work } of collect()) {
      const container = el.querySelector(".textAreaIn") || el;
      let row = el.querySelector(".danime-notify-row");
      let input;

      if (!row) {
        const created = createToggle();
        row = created.row;
        input = created.input;
        const workId = work.workId;
        input.addEventListener("change", () => {
          onToggleChange(workId, input, row.querySelector(".danime-notify-toggle"))
            .catch(() => {});
        });
        container.append(row);
      } else {
        input = row.querySelector("input");
      }

      const book = container.querySelector(".bookbtnArea");
      if (book && book.parentNode === container) {
        if (row.previousElementSibling !== book) {
          container.insertBefore(row, book.nextSibling);
        }
      } else if (row.parentNode !== container) {
        container.append(row);
      }

      const toggle = row.querySelector(".danime-notify-toggle");
      const enabled = isSelected(work.workId);
      if (input.checked !== enabled) {
        input.checked = enabled;
      }
      toggle.classList.toggle("is-on", enabled);
    }
  }

  function scheduleApply() {
    if (applyScheduled) {
      return;
    }
    applyScheduled = true;
    requestAnimationFrame(() => {
      applyScheduled = false;
      applyToggles();
    });
  }

  function startObserver() {
    const observer = new MutationObserver(() => {
      scheduleApply();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message && message.type === "GET_WORKS") {
      sendResponse({
        works: scan(),
        pageUrl: location.href,
        title: document.title
      });
      return true;
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes.selectedWorks) {
      const value = changes.selectedWorks.newValue;
      selectedCache = value && typeof value === "object" ? value : {};
      applyToggles();
    }
  });

  loadSelected().then(() => {
    applyToggles();
    startObserver();
  });
})();
