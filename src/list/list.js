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
    node.append(child);
  }
  return node;
}

function formatDate(dateStr) {
  if (!dateStr) {
    return "";
  }
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return dateStr;
  }
  return `${Number(match[2])}月${Number(match[3])}日`;
}

function render(content, payload, date) {
  content.textContent = "";

  const lead = payload
    ? `${formatDate(date)} ${payload.slotLabel} に配信開始`
    : "";

  if (!payload || !Array.isArray(payload.works) || !payload.works.length) {
    content.append(h("p", { class: "empty", text: "通知の情報が見つかりませんでした。" }));
    return;
  }

  const list = h("ul", { class: "work-list" });

  for (const work of payload.works) {
    const img = h("img", { alt: "", loading: "lazy" });
    if (work.image) {
      img.src = work.image;
      img.addEventListener("error", () => {
        img.style.visibility = "hidden";
      });
    }

    const link = h("a", {
      href: work.url,
      target: "_blank",
      rel: "noopener noreferrer"
    }, [
      img,
      h("span", { class: "title", text: work.title })
    ]);

    list.append(h("li", { class: "work-item" }, [link]));
  }

  content.append(h("p", { class: "lead", text: lead }));
  content.append(list);
}

async function main() {
  const content = document.getElementById("content");
  const params = new URLSearchParams(location.search);
  const id = params.get("id");

  if (!id) {
    render(content, null, null);
    return;
  }

  const stored = await chrome.storage.local.get("notificationPayloads");
  const payloads = stored.notificationPayloads || {};
  const payload = payloads[id];

  render(content, payload, payload ? payload.date : null);
}

document.getElementById("close").addEventListener("click", () => {
  window.close();
});

main().catch(() => {
  render(document.getElementById("content"), null, null);
});
