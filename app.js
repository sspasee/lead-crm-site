import { decryptSnapshotBundle } from "./crypto.js";

const SESSION_PWD_KEY = "lead_parser_pages_pwd";
const EDITS_STORAGE_KEY = "lead_parser_pages_crm_v1";

const CRM_STATUS_OPTIONS = [
  { value: "new", label: "Новый" },
  { value: "sent", label: "Отправлено" },
  { value: "replied", label: "Ответил" },
  { value: "in_progress", label: "В работе" },
  { value: "converted", label: "Сделка" },
  { value: "ignored", label: "Пропущен" },
];

const ISSUE_LABELS = {
  NO_WEBSITE: "Нет сайта",
  SOCIAL_ONLY_WEBSITE: "Сайт = соцсеть",
  WEBSITE_DEAD: "Сайт не работает",
  WEBSITE_OUTDATED: "Сайт устарел",
  PHONE_MISMATCH: "Разные телефоны",
  PHONE_MISSING_OR_INVALID: "Нет / битый телефон",
  ADDRESS_MISMATCH: "Расхождение адреса",
  PRICES_MISSING: "Нет прайса",
  PRICES_INCONSISTENT: "Разный прайс",
  SINGLE_PLATFORM_ONLY: "Только 1 площадка",
};

const TG_TYPE_LABELS = {
  personal: "личка",
  personal_account: "личка",
  channel: "канал",
  group: "группа",
  bot: "бот",
};

const WA_TYPE_LABELS = {
  phone: "номер",
  direct_phone: "номер",
  business: "бизнес",
  business_link: "бизнес",
  group: "группа",
  group_invite: "группа",
};

const state = {
  bundle: null,
  snapshot: null,
  leads: [],
  filtered: [],
  edits: {},
  filters: {
    search: "",
    city: "",
    query: "",
    priority: "",
    messenger: "",
    issue: "",
    crm_status: "",
    sort: "priority:asc",
  },
  offset: 0,
  limit: 50,
  activeLeadId: null,
};

let searchTimer = null;

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(val) {
  if (val === null || val === undefined) return "";
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeExternalUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    const parsed = new URL(candidate);
    if (["http:", "https:", "tg:", "whatsapp:"].includes(parsed.protocol)) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function formatDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function showToast(message, type = "info") {
  const box = $("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${type === "error" ? "is-error" : type === "success" ? "is-success" : ""}`;
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

async function copyText(text) {
  if (!text) return false;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } finally {
    document.body.removeChild(ta);
  }
  return ok;
}

/* ---------------- Local Edits Persistence ---------------- */

function loadEdits() {
  try {
    const raw = localStorage.getItem(EDITS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveEdits() {
  try {
    localStorage.setItem(EDITS_STORAGE_KEY, JSON.stringify(state.edits));
  } catch {
    // ignore quota errors
  }
  updateChangesBadge();
}

function updateChangesBadge() {
  const count = Object.keys(state.edits).length;
  $("changes-count").textContent = String(count);
  $("export-changes-btn").hidden = count === 0;
  $("clear-local-edits-btn").hidden = count === 0;
}

function applyLocalEdit(leadId, patch) {
  const lead = state.leads.find((l) => l.lead_id === leadId);
  if (!lead) return;
  const currentEdit = state.edits[String(leadId)] || { lead_id: leadId };
  const nextEdit = {
    ...currentEdit,
    ...patch,
    lead_id: leadId,
    updated_at: new Date().toISOString(),
  };
  state.edits[String(leadId)] = nextEdit;
  Object.assign(lead, patch);
  if (patch.outreach_message !== undefined) {
    lead.pitch_edited = true;
  }
  saveEdits();
  applyFiltersAndRender();
  if (state.activeLeadId === leadId) {
    renderLeadDrawer(lead);
  }
}

/* ---------------- Unlock & Load ---------------- */

async function fetchDefaultBundle() {
  if (state.bundle) return state.bundle;
  const resp = await fetch("./data/leads.enc.json", { cache: "no-store" });
  if (!resp.ok) {
    throw new Error("Файл ./data/leads.enc.json не найден. Соберите и опубликуйте снимок из локального парсера.");
  }
  state.bundle = await resp.json();
  return state.bundle;
}

async function unlockWithPassword(password, rememberSession) {
  const errEl = $("unlock-error");
  errEl.hidden = true;
  $("unlock-btn").disabled = true;
  $("unlock-btn").textContent = "Расшифровка...";

  try {
    const bundle = await fetchDefaultBundle();
    const decrypted = await decryptSnapshotBundle(bundle, password);
    if (rememberSession) {
      sessionStorage.setItem(SESSION_PWD_KEY, password);
    } else {
      sessionStorage.removeItem(SESSION_PWD_KEY);
    }

    state.snapshot = decrypted;
    state.edits = loadEdits();
    state.leads = (decrypted.leads || []).map((item) => {
      const ov = state.edits[String(item.lead_id)];
      return ov ? { ...item, ...ov } : item;
    });

    $("lock-screen").hidden = true;
    $("crm-app").hidden = false;
    $("snapshot-meta").textContent = `Снимок от ${formatDateTime(decrypted.exported_at)} · Лидов: ${state.leads.length}`;

    populateFilterOptions();
    updateChangesBadge();
    applyFiltersAndRender();
  } catch (err) {
    sessionStorage.removeItem(SESSION_PWD_KEY);
    errEl.textContent = err.message || "Ошибка расшифровки.";
    errEl.hidden = false;
  } finally {
    $("unlock-btn").disabled = false;
    $("unlock-btn").textContent = "Разблокировать CRM";
  }
}

function lockApp() {
  sessionStorage.removeItem(SESSION_PWD_KEY);
  state.snapshot = null;
  state.leads = [];
  state.filtered = [];
  closeDrawer();
  $("crm-app").hidden = true;
  $("lock-screen").hidden = false;
  $("unlock-password").value = "";
  $("unlock-password").focus();
}

/* ---------------- Filters, KPI, Table ---------------- */

function populateFilterOptions() {
  const cities = Array.from(new Set(state.leads.map((l) => l.city).filter(Boolean))).sort();
  const queries = Array.from(new Set(state.leads.map((l) => l.query).filter(Boolean))).sort();

  const citySel = $("f-city");
  citySel.innerHTML = '<option value="">Все города</option>';
  cities.forEach((c) => {
    const opt = document.createElement("option");
    opt.value = c;
    opt.textContent = c;
    citySel.appendChild(opt);
  });

  const querySel = $("f-query");
  querySel.innerHTML = '<option value="">Все запросы</option>';
  queries.forEach((q) => {
    const opt = document.createElement("option");
    opt.value = q;
    opt.textContent = q;
    querySel.appendChild(opt);
  });
}

function renderKpi(leadsScope) {
  const high = leadsScope.filter((l) => l.priority === "High").length;
  const med = leadsScope.length - high;
  const tg = leadsScope.filter((l) => l.tg_primary || (l.tg_contacts || []).length).length;
  const wa = leadsScope.filter((l) => l.wa_primary || (l.wa_contacts || []).length).length;
  const both = leadsScope.filter(
    (l) =>
      (l.tg_primary || (l.tg_contacts || []).length) &&
      (l.wa_primary || (l.wa_contacts || []).length)
  ).length;
  const cntNew = leadsScope.filter((l) => (l.crm_status || "new") === "new").length;
  const cntSent = leadsScope.filter((l) => l.crm_status === "sent").length;
  const cntActive = leadsScope.filter((l) =>
    ["replied", "in_progress", "converted"].includes(l.crm_status)
  ).length;

  $("kpi-total").textContent = String(leadsScope.length);
  $("kpi-sub-high").textContent = `High: ${high} · Medium: ${med}`;
  $("kpi-tg").textContent = String(tg);
  $("kpi-sub-both").textContent = `TG + WA: ${both}`;
  $("kpi-wa").textContent = String(wa);
  $("kpi-new").textContent = String(cntNew);
  $("kpi-sub-sent").textContent = `Отправлено: ${cntSent}`;
  $("kpi-active").textContent = String(cntActive);
}

function applyFiltersAndRender() {
  const f = state.filters;
  const needle = f.search.trim().toLowerCase();

  let list = state.leads.filter((item) => {
    if (f.city && item.city !== f.city) return false;
    if (f.query && item.query !== f.query) return false;
    if (f.priority && item.priority !== f.priority) return false;
    if (f.crm_status && (item.crm_status || "new") !== f.crm_status) return false;
    if (f.issue && !(item.issues || []).includes(f.issue)) return false;
    const hasTg = Boolean(item.tg_primary || (item.tg_contacts || []).length);
    const hasWa = Boolean(item.wa_primary || (item.wa_contacts || []).length);
    if (f.messenger === "tg" && !hasTg) return false;
    if (f.messenger === "wa" && !hasWa) return false;
    if (f.messenger === "both" && !(hasTg && hasWa)) return false;

    if (needle) {
      const hay = [
        item.company_name,
        item.city,
        item.query,
        item.tg_primary,
        item.wa_primary,
        ...(item.phones_2gis || []),
        ...(item.phones_yandex || []),
        item.address_2gis || "",
        item.address_yandex || "",
        item.website_url || "",
        item.crm_note || "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  const [sortBy, sortDir] = f.sort.split(":");
  const mult = sortDir === "desc" ? -1 : 1;
  list.sort((a, b) => {
    if (sortBy === "company_name") {
      return a.company_name.localeCompare(b.company_name, "ru") * mult;
    }
    if (sortBy === "issues_count") {
      return ((a.issues || []).length - (b.issues || []).length) * mult;
    }
    if (sortBy === "match_score") {
      return ((a.match_score || 0) - (b.match_score || 0)) * mult;
    }
    const pa = a.priority === "High" ? 0 : 1;
    const pb = b.priority === "High" ? 0 : 1;
    return (pa - pb || a.lead_id - b.lead_id) * mult;
  });

  state.filtered = list;
  renderKpi(
    state.leads.filter(
      (i) => (!f.city || i.city === f.city) && (!f.query || i.query === f.query)
    )
  );
  renderTable();
}

function renderMessengerButtons(lead) {
  const blocks = [];
  if (lead.tg_primary) {
    const safeUrl = safeExternalUrl(lead.tg_primary);
    const label = TG_TYPE_LABELS[lead.tg_type] || lead.tg_type || "TG";
    if (safeUrl) {
      blocks.push(
        `<a class="msg-btn msg-btn-tg" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" data-stop-row="1">
          <span>Telegram</span>
          <span class="msg-sub">${escapeHtml(label)}</span>
        </a>`
      );
    }
  }
  if (lead.wa_primary) {
    const safeUrl = safeExternalUrl(lead.wa_primary);
    const label = WA_TYPE_LABELS[lead.wa_type] || lead.wa_type || "WA";
    if (safeUrl) {
      blocks.push(
        `<a class="msg-btn msg-btn-wa" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" data-stop-row="1">
          <span>WhatsApp</span>
          <span class="msg-sub">${escapeHtml(label)}</span>
        </a>`
      );
    }
  }
  return `<div class="messenger-stack">${blocks.join("") || '<span class="muted">—</span>'}</div>`;
}

function renderTable() {
  const tbody = $("leads-tbody");
  const total = state.filtered.length;
  const pageItems = state.filtered.slice(state.offset, state.offset + state.limit);

  if (!pageItems.length) {
    tbody.innerHTML = "";
    $("leads-empty").hidden = false;
  } else {
    $("leads-empty").hidden = true;
    tbody.innerHTML = pageItems
      .map((lead) => {
        const priBadge =
          lead.priority === "High"
            ? '<span class="badge badge-high">High</span>'
            : '<span class="badge badge-medium">Medium</span>';
        const siteUrl = safeExternalUrl(lead.website_url);
        const siteLine = siteUrl
          ? `<a href="${escapeHtml(siteUrl)}" target="_blank" rel="noopener noreferrer" data-stop-row="1">${escapeHtml(lead.website_url)}</a> <span class="muted">(${escapeHtml(lead.website_status)})</span>`
          : `<span class="muted">${escapeHtml(lead.website_status || "Нет сайта")}</span>`;
        const issuePills = (lead.issues || [])
          .slice(0, 4)
          .map(
            (code) =>
              `<span class="badge badge-issue">${escapeHtml(ISSUE_LABELS[code] || code)}</span>`
          )
          .join("");

        const crmOpts = CRM_STATUS_OPTIONS.map(
          (opt) =>
            `<option value="${escapeHtml(opt.value)}" ${opt.value === (lead.crm_status || "new") ? "selected" : ""}>${escapeHtml(opt.label)}</option>`
        ).join("");
        const addr = lead.address_2gis || lead.address_yandex || "";
        const phones = Array.from(
          new Set([...(lead.phones_2gis || []), ...(lead.phones_yandex || [])])
        ).slice(0, 2);

        return `
        <tr data-lead-id="${lead.lead_id}">
          <td>${priBadge}</td>
          <td>
            <div class="company-name">${escapeHtml(lead.company_name)}</div>
            <div class="company-meta">${escapeHtml(lead.city)} · ${escapeHtml(lead.query)}${addr ? ` · ${escapeHtml(addr)}` : ""}</div>
            ${phones.length ? `<div class="muted">${escapeHtml(phones.join(", "))}</div>` : ""}
          </td>
          <td>${renderMessengerButtons(lead)}</td>
          <td>
            <div>${siteLine}</div>
            <div class="issues-wrap">${issuePills}</div>
          </td>
          <td>
            <select class="crm-select" data-action="crm-status" data-lead-id="${lead.lead_id}" data-status="${escapeHtml(lead.crm_status || "new")}" data-stop-row="1">${crmOpts}</select>
          </td>
          <td>
            <div class="pitch-actions" data-stop-row="1">
              <div class="pitch-preview">${escapeHtml(lead.outreach_message)}</div>
              <div class="btn-row">
                <button class="btn btn-secondary btn-xs" type="button" data-action="copy-pitch" data-lead-id="${lead.lead_id}">Копировать</button>
                <button class="btn btn-primary btn-xs" type="button" data-action="copy-send" data-lead-id="${lead.lead_id}">Скопировал → Отправлено</button>
              </div>
            </div>
          </td>
        </tr>`;
      })
      .join("");
  }

  const from = total === 0 ? 0 : state.offset + 1;
  const to = Math.min(state.offset + pageItems.length, total);
  $("page-info").textContent = `Показано ${from}–${to} из ${total}`;
  $("prev-page-btn").disabled = state.offset <= 0;
  $("next-page-btn").disabled = state.offset + state.limit >= total;
}

/* ---------------- Drawer ---------------- */

function renderCardCol(title, card, fallbackUrl) {
  if (!card) {
    return `<div class="compare-col"><h4><span>${escapeHtml(title)}</span><span class="badge badge-medium">Нет</span></h4><div class="muted">Карточка отсутствует</div></div>`;
  }
  const safeUrl = safeExternalUrl(card.url || fallbackUrl);
  const safeSite = safeExternalUrl(card.website);
  const pricesCount = card.price_info?.items_count || 0;
  return `
    <div class="compare-col">
      <h4>
        <span>${escapeHtml(title)}</span>
        ${safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-xs">Карта</a>` : ""}
      </h4>
      <div class="kv-list">
        <div class="kv-row"><span class="kv-label">Название</span><span>${escapeHtml(card.name)}</span></div>
        <div class="kv-row"><span class="kv-label">Телефоны</span><span>${escapeHtml((card.phones || []).join(", ") || "—")}</span></div>
        <div class="kv-row"><span class="kv-label">Адрес</span><span>${escapeHtml(card.address_raw || "—")}</span></div>
        <div class="kv-row"><span class="kv-label">Сайт</span><span>${safeSite ? `<a href="${escapeHtml(safeSite)}" target="_blank" rel="noopener noreferrer">${escapeHtml(card.website)}</a>` : "—"}</span></div>
        <div class="kv-row"><span class="kv-label">Прайс</span><span>${pricesCount} поз.</span></div>
      </div>
    </div>`;
}

function openDrawer(leadId) {
  const lead = state.leads.find((l) => l.lead_id === leadId);
  if (!lead) return;
  state.activeLeadId = leadId;
  $("drawer-backdrop").hidden = false;
  $("lead-drawer").classList.add("is-open");
  $("lead-drawer").setAttribute("aria-hidden", "false");
  renderLeadDrawer(lead);
}

function closeDrawer() {
  state.activeLeadId = null;
  $("drawer-backdrop").hidden = true;
  $("lead-drawer").classList.remove("is-open");
  $("lead-drawer").setAttribute("aria-hidden", "true");
}

function renderLeadDrawer(lead) {
  $("drawer-title").textContent = lead.company_name;
  $("drawer-subtitle").textContent = `${lead.city} · ${lead.query} · Lead #${lead.lead_id}`;
  $("drawer-badges").innerHTML = `
    <span class="badge ${lead.priority === "High" ? "badge-high" : "badge-medium"}">${escapeHtml(lead.priority)}</span>
    ${lead.match_reason ? `<span class="badge badge-medium">Склейка: ${escapeHtml(lead.match_score)} (${escapeHtml(lead.match_reason)})</span>` : ""}
    ${state.edits[String(lead.lead_id)] ? '<span class="badge badge-warn">Изменено в этом браузере</span>' : ""}
  `;

  const crmOpts = CRM_STATUS_OPTIONS.map(
    (opt) =>
      `<option value="${escapeHtml(opt.value)}" ${opt.value === (lead.crm_status || "new") ? "selected" : ""}>${escapeHtml(opt.label)}</option>`
  ).join("");

  const tgHtml = (lead.tg_contacts || []).length
    ? lead.tg_contacts
        .map((c) => {
          const link = safeExternalUrl(c.tg_admin_contact || c.url);
          return `<div class="contact-row"><div><strong>${escapeHtml(c.handle)}</strong> <span class="muted">(${escapeHtml(c.type)})</span></div>${link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-xs">Открыть TG</a>` : ""}</div>`;
        })
        .join("")
    : '<div class="muted">Telegram не найден</div>';

  const waHtml = (lead.wa_contacts || []).length
    ? lead.wa_contacts
        .map((c) => {
          const link = safeExternalUrl(c.url);
          return `<div class="contact-row"><div><strong>${escapeHtml(c.identifier)}</strong> <span class="muted">(${escapeHtml(c.type)})</span></div>${link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-xs">Открыть WA</a>` : ""}</div>`;
        })
        .join("")
    : '<div class="muted">WhatsApp не найден</div>';

  const issuesHtml = (lead.issue_details || []).length
    ? `<ul style="margin:0;padding-left:18px;">${lead.issue_details
        .map((d) => `<li>${escapeHtml(d)}</li>`)
        .join("")}</ul>`
    : '<div class="muted">Ошибок не выявлено</div>';

  $("drawer-body").innerHTML = `
    <div class="drawer-section">
      <h3>CRM-статус и заметка</h3>
      <div class="form-stack">
        <div class="field">
          <label for="d-crm-status">Статус отписки</label>
          <select id="d-crm-status" class="input">${crmOpts}</select>
        </div>
        <div class="field">
          <label for="d-crm-note">Заметка</label>
          <textarea id="d-crm-note" class="input" placeholder="Заметка по переговорам...">${escapeHtml(lead.crm_note || "")}</textarea>
        </div>
        <div class="form-actions">
          <button class="btn btn-primary btn-sm" id="d-save-crm" type="button">Сохранить CRM</button>
        </div>
      </div>
    </div>

    <div class="drawer-section">
      <h3>Сообщение (Питч)</h3>
      <div class="form-stack">
        <textarea id="d-pitch" class="input" style="min-height:110px;">${escapeHtml(lead.outreach_message)}</textarea>
        <div class="form-actions">
          <button class="btn btn-primary btn-sm" id="d-copy-send" type="button">Скопировать и отметить «Отправлено»</button>
          <button class="btn btn-secondary btn-sm" id="d-copy-pitch" type="button">Копировать</button>
          <button class="btn btn-secondary btn-sm" id="d-save-pitch" type="button">Сохранить текст</button>
        </div>
      </div>
    </div>

    <div class="drawer-section">
      <h3>Контакты</h3>
      <div class="compare-grid">
        <div class="kv-list"><span class="kv-label">Telegram</span>${tgHtml}</div>
        <div class="kv-list"><span class="kv-label">WhatsApp</span>${waHtml}</div>
      </div>
    </div>

    <div class="drawer-section">
      <h3>Аудит</h3>
      ${issuesHtml}
    </div>

    <div class="drawer-section">
      <h3>Сравнение: 2ГИС vs Яндекс Карты</h3>
      <div class="compare-grid">
        ${renderCardCol("2ГИС", lead.twogis_card, lead.url_2gis)}
        ${renderCardCol("Яндекс Карты", lead.yandex_card, lead.url_yandex)}
      </div>
    </div>
  `;

  $("d-save-crm").addEventListener("click", () => {
    applyLocalEdit(lead.lead_id, {
      crm_status: $("d-crm-status").value,
      crm_note: $("d-crm-note").value,
    });
    showToast("CRM-статус и заметка сохранены в браузере", "success");
  });

  $("d-save-pitch").addEventListener("click", () => {
    applyLocalEdit(lead.lead_id, { outreach_message: $("d-pitch").value });
    showToast("Текст сообщения сохранён в браузере", "success");
  });

  $("d-copy-pitch").addEventListener("click", async () => {
    const ok = await copyText($("d-pitch").value);
    showToast(ok ? "Скопировано" : "Ошибка копирования", ok ? "success" : "error");
  });

  $("d-copy-send").addEventListener("click", async () => {
    const ok = await copyText($("d-pitch").value);
    if (!ok) {
      showToast("Ошибка копирования", "error");
      return;
    }
    applyLocalEdit(lead.lead_id, {
      crm_status: "sent",
      outreach_message: $("d-pitch").value,
    });
    showToast("Скопировано и отмечено «Отправлено»", "success");
  });
}

/* ---------------- Downloads (Changes JSON / CSV) ---------------- */

function downloadBlob(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function exportCsvFromFiltered() {
  if (!state.filtered.length) {
    showToast("Нет лидов для экспорта", "error");
    return;
  }
  const headers = [
    "Компания",
    "Приоритет",
    "CRM-статус",
    "TG",
    "WhatsApp",
    "Сайт",
    "Ошибки",
    "Заметка",
    "Сообщение",
  ];
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [headers.map(esc).join(";")];
  state.filtered.forEach((l) => {
    rows.push(
      [
        l.company_name,
        l.priority,
        l.crm_status || "new",
        l.tg_primary || "—",
        l.wa_primary || "—",
        l.website_url || l.website_status || "—",
        (l.issue_details || []).join(" | "),
        l.crm_note || "",
        l.outreach_message || "",
      ]
        .map(esc)
        .join(";")
    );
  });
  const datePart = new Date().toISOString().slice(0, 10);
  downloadBlob("\uFEFF" + rows.join("\r\n"), `crm_leads_${datePart}.csv`, "text/csv;charset=utf-8");
}

function exportCrmChangesJson() {
  const updates = Object.values(state.edits);
  if (!updates.length) return;
  const datePart = new Date().toISOString().slice(0, 10);
  downloadBlob(
    JSON.stringify({ updates }, null, 2),
    `crm_changes_${datePart}.json`,
    "application/json;charset=utf-8"
  );
  showToast(`Выгружено правок: ${updates.length}`, "success");
}

/* ---------------- Bindings ---------------- */

function bindEvents() {
  $("unlock-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    unlockWithPassword($("unlock-password").value, $("remember-session").checked);
  });

  $("custom-bundle-file").addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      state.bundle = JSON.parse(text);
      showToast(`Файл ${file.name} загружен. Введите пароль.`, "success");
      $("unlock-password").focus();
    } catch {
      showToast("Некорректный JSON-файл", "error");
    }
  });

  $("lock-btn").addEventListener("click", lockApp);
  $("export-csv-btn").addEventListener("click", exportCsvFromFiltered);
  $("export-changes-btn").addEventListener("click", exportCrmChangesJson);
  $("clear-local-edits-btn").addEventListener("click", () => {
    if (!window.confirm("Удалить невыгруженные локальные правки из браузера?")) return;
    localStorage.removeItem(EDITS_STORAGE_KEY);
    state.edits = {};
    if (state.snapshot) {
      state.leads = (state.snapshot.leads || []).map((l) => ({ ...l }));
    }
    updateChangesBadge();
    applyFiltersAndRender();
    showToast("Локальные правки очищены", "info");
  });

  $("f-search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.filters.search = $("f-search").value;
      state.offset = 0;
      applyFiltersAndRender();
    }, 200);
  });

  ["f-city", "f-query", "f-priority", "f-messenger", "f-issue", "f-crm-status", "f-sort"].forEach(
    (id) => {
      $(id).addEventListener("change", () => {
        state.filters.city = $("f-city").value;
        state.filters.query = $("f-query").value;
        state.filters.priority = $("f-priority").value;
        state.filters.messenger = $("f-messenger").value;
        state.filters.issue = $("f-issue").value;
        state.filters.crm_status = $("f-crm-status").value;
        state.filters.sort = $("f-sort").value;
        state.offset = 0;
        applyFiltersAndRender();
      });
    }
  );

  $("reset-filters-btn").addEventListener("click", () => {
    $("f-search").value = "";
    $("f-city").value = "";
    $("f-query").value = "";
    $("f-priority").value = "";
    $("f-messenger").value = "";
    $("f-issue").value = "";
    $("f-crm-status").value = "";
    $("f-sort").value = "priority:asc";
    state.filters = {
      search: "",
      city: "",
      query: "",
      priority: "",
      messenger: "",
      issue: "",
      crm_status: "",
      sort: "priority:asc",
    };
    state.offset = 0;
    applyFiltersAndRender();
  });

  $("prev-page-btn").addEventListener("click", () => {
    state.offset = Math.max(0, state.offset - state.limit);
    renderTable();
  });
  $("next-page-btn").addEventListener("click", () => {
    state.offset += state.limit;
    renderTable();
  });

  $("leads-tbody").addEventListener("change", (ev) => {
    const sel = ev.target.closest('select[data-action="crm-status"]');
    if (!sel) return;
    applyLocalEdit(Number(sel.dataset.leadId), { crm_status: sel.value });
    showToast("Статус обновлён в браузере", "success");
  });

  $("leads-tbody").addEventListener("click", async (ev) => {
    const btn = ev.target.closest("button[data-action]");
    if (btn) {
      ev.stopPropagation();
      const leadId = Number(btn.dataset.leadId);
      const lead = state.leads.find((l) => l.lead_id === leadId);
      if (!lead) return;
      if (btn.dataset.action === "copy-pitch") {
        const ok = await copyText(lead.outreach_message);
        showToast(ok ? "Питч скопирован" : "Ошибка копирования", ok ? "success" : "error");
      } else if (btn.dataset.action === "copy-send") {
        const ok = await copyText(lead.outreach_message);
        if (!ok) {
          showToast("Ошибка копирования", "error");
          return;
        }
        applyLocalEdit(leadId, { crm_status: "sent" });
        showToast("Скопировано и отмечено «Отправлено»", "success");
      }
      return;
    }

    if (ev.target.closest('[data-stop-row="1"]')) return;
    const row = ev.target.closest("tr[data-lead-id]");
    if (row) openDrawer(Number(row.dataset.leadId));
  });

  $("close-drawer-btn").addEventListener("click", closeDrawer);
  $("drawer-backdrop").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") closeDrawer();
  });
}

function init() {
  bindEvents();
  const savedPwd = sessionStorage.getItem(SESSION_PWD_KEY);
  if (savedPwd) {
    unlockWithPassword(savedPwd, true);
  }
}

init();
