const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const BUILTIN = chrome.runtime.getManifest().content_scripts[0].matches;
const MODES = { direct: "напрямую в бота", lastfm: "через Last.fm" };
let tab = null;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

function matchPattern(pattern, url) {
  const re = "^" + pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$";
  return new RegExp(re).test(url);
}

function trackRow(t, tag) {
  const cover = t.cover_url ? el("img", { src: t.cover_url, alt: "" }) : el("div", { className: "ph" });
  return el("div", { className: "track" }, cover, el("div", {}, el("b", { textContent: t.track }), el("span", { textContent: t.artist + (t.site ? ` · ${t.site}` : "") })), tag);
}

function statusTag(status) {
  if (status === "ok") return el("span", { className: "tag", textContent: "✓" });
  if (status === "pending") return el("span", { className: "tag wait", textContent: "ждёт подписки" });
  return el("span", { className: "tag bad", textContent: status.replace(/^rejected:?/, "") || "отклонён" });
}

async function render() {
  const s = await chrome.storage.local.get({ token: "", enabled: true, sites: [], me: null, lastError: null, queue: [], recent: [], subscription: null });
  const { nowPlaying } = await chrome.storage.session.get("nowPlaying");

  $("enabled").checked = s.enabled;
  if (s.token && !$("token").value) $("token").value = s.token;

  if (s.me && s.token) {
    const who = s.me.username ? `${s.me.first_name} (@${s.me.username})` : s.me.first_name;
    $("me").replaceChildren(`${who} · режим: ${MODES[s.me.mode] || s.me.mode} · `, el("span", { className: "muted", textContent: "сменить: /scrobble_mode" }));
  }

  $("error").hidden = !s.lastError || s.lastError.code === "subscription_required";
  if (s.lastError) $("error").textContent = s.lastError.text;
  $("sub").hidden = !(s.subscription && s.subscription.required);

  $("np").replaceChildren(nowPlaying ? trackRow(nowPlaying) : "Ничего");

  $("queue").replaceChildren(s.queue.length ? `· в очереди ${s.queue.length} ` : "");
  if (s.queue.length) $("queue").append(el("button", { className: "ghost", textContent: "Отправить", onclick: () => send({ type: "flush" }).then(render) }));
  $("recent").replaceChildren(...(s.recent.length ? s.recent.slice(0, 10).map((r) => el("li", {}, trackRow(r, statusTag(r.status)))) : [el("li", { className: "muted", textContent: "Пока пусто" })]));

  renderSites(s.sites);
}

function renderSites(sites) {
  const box = $("site");
  box.replaceChildren();
  if (tab && /^https?:/.test(tab.url)) {
    const origin = new URL(tab.url).origin;
    const host = new URL(tab.url).hostname;
    if (BUILTIN.some((p) => matchPattern(p, tab.url))) {
      box.append(el("span", { className: "muted", textContent: `${host} поддерживается` }));
    } else if (sites.includes(origin)) {
      box.append(el("span", { className: "muted", textContent: `${host} добавлен` }));
    } else {
      box.append(
        el("button", {
          textContent: `Скробблить на ${host}`,
          onclick: async () => {
            const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
            if (!granted) return;
            await send({ type: "addSite", origin, tabId: tab.id });
            render();
          },
        }),
      );
    }
  }
  $("sites").replaceChildren(
    ...sites.map((origin) =>
      el("li", {}, el("span", { textContent: new URL(origin).hostname }), el("button", { className: "ghost", textContent: "Убрать", onclick: () => send({ type: "removeSite", origin }).then(render) })),
    ),
  );
}

$("tokenForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const token = $("token").value.trim();
  await chrome.storage.local.set({ token, me: null });
  $("me").textContent = "Проверяю…";
  const r = await send({ type: "check" });
  if (!r || !r.ok) $("me").textContent = "Не удалось проверить токен";
  render();
});

$("enabled").addEventListener("change", (e) => send({ type: "setEnabled", enabled: e.target.checked }));

chrome.storage.onChanged.addListener(() => render());

chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => {
  tab = t || null;
  render();
});
