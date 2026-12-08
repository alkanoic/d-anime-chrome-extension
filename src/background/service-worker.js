const TICK_ALARM = "danime-lineup-tick";
const NOTIFICATION_STORE = "notificationPayloads";
const PAYLOAD_LIMIT = 100;
const LATE_WINDOW_MINUTES = 4;

async function ensureAlarm() {
  const existing = await chrome.alarms.get(TICK_ALARM);
  if (!existing) {
    await chrome.alarms.create(TICK_ALARM, { periodInMinutes: 1 });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
});

ensureAlarm();

function getJst(date) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    parts[part.type] = part.value;
  }
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: weekdayMap[parts.weekday],
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    dateStr: `${parts.year}-${parts.month}-${parts.day}`
  };
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function prunePayloads(store) {
  const keys = Object.keys(store);
  if (keys.length <= PAYLOAD_LIMIT) {
    return store;
  }
  const result = {};
  for (const key of keys.slice(keys.length - PAYLOAD_LIMIT)) {
    result[key] = store[key];
  }
  return result;
}

async function checkDue() {
  const stored = await chrome.storage.local.get("selectedWorks");
  const selectedWorks = stored.selectedWorks || {};
  const works = Object.values(selectedWorks);
  if (!works.length) {
    return;
  }

  const jst = getJst(new Date());
  const nowMinutes = jst.hour * 60 + jst.minute;
  const due = [];

  for (const work of works) {
    if (
      typeof work.airWeekday !== "number" ||
      typeof work.airHour !== "number" ||
      typeof work.airMinute !== "number"
    ) {
      continue;
    }
    if (work.startDate && jst.dateStr < work.startDate) {
      continue;
    }
    if (work.airWeekday !== jst.weekday) {
      continue;
    }
    if (work.lastNotifiedDate === jst.dateStr) {
      continue;
    }
    const slot = work.airHour * 60 + work.airMinute;
    if (nowMinutes < slot || nowMinutes > slot + LATE_WINDOW_MINUTES) {
      continue;
    }
    due.push(work);
  }

  if (!due.length) {
    return;
  }

  const groups = new Map();
  for (const work of due) {
    const key = `${work.airWeekday}-${pad(work.airHour)}:${pad(work.airMinute)}`;
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push(work);
  }

  const storeResult = await chrome.storage.local.get(NOTIFICATION_STORE);
  const payloads = storeResult[NOTIFICATION_STORE] || {};
  const nextPayloads = { ...payloads };
  const nextSelected = { ...selectedWorks };

  for (const [slotKey, list] of groups) {
    list.sort((a, b) => a.title.localeCompare(b.title, "ja"));
    const notificationId = `danime-${jst.dateStr}-${slotKey}`;
    const slotLabel = `${pad(list[0].airHour)}:${pad(list[0].airMinute)}`;
    const payload = {
      date: jst.dateStr,
      slotLabel,
      works: list.map((work) => ({
        workId: work.workId,
        title: work.title,
        url: work.url,
        image: work.image
      }))
    };
    nextPayloads[notificationId] = payload;

    if (!payloads[notificationId]) {
      const title = list.length === 1 ? list[0].title : `${slotLabel} 配信開始`;
      let message;
      if (list.length === 1) {
        message = `${slotLabel} に新しいエピソードが配信されます`;
      } else {
        const names = list.slice(0, 5).map((work) => work.title);
        message = names.join("、");
        if (list.length > 5) {
          message += `、ほか${list.length - 5}作品`;
        }
      }
      await chrome.notifications.create(notificationId, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon128.png"),
        title,
        message,
        contextMessage: "dアニメストア",
        priority: 2
      });
    }

    for (const work of list) {
      nextSelected[work.workId] = {
        ...work,
        lastNotifiedDate: jst.dateStr
      };
    }
  }

  await chrome.storage.local.set({
    selectedWorks: nextSelected,
    [NOTIFICATION_STORE]: prunePayloads(nextPayloads)
  });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === TICK_ALARM) {
    checkDue().catch(() => {});
  }
});

async function handleNotificationClick(notificationId) {
  const storeResult = await chrome.storage.local.get(NOTIFICATION_STORE);
  const payloads = storeResult[NOTIFICATION_STORE] || {};
  const payload = payloads[notificationId];
  if (!payload || !Array.isArray(payload.works) || !payload.works.length) {
    return;
  }
  if (payload.works.length === 1) {
    await chrome.tabs.create({ url: payload.works[0].url });
    return;
  }
  const listUrl = chrome.runtime.getURL(
    `src/list/list.html?id=${encodeURIComponent(notificationId)}`
  );
  await chrome.tabs.create({ url: listUrl });
}

chrome.notifications.onClicked.addListener((notificationId) => {
  handleNotificationClick(notificationId).catch(() => {});
});

async function sendTestNotification() {
  await ensureAlarm();
  await chrome.notifications.create(`danime-test-${Date.now()}`, {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title: "dアニメ配信通知（テスト）",
    message: "通知の設定は正常です。",
    contextMessage: "dアニメストア",
    priority: 2
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === "TEST_NOTIFY") {
    sendTestNotification()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  if (message && message.type === "REBUILD") {
    ensureAlarm()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  return false;
});
