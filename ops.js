/* Romeo Lane Nagpur — operations back office.
   Issues for the team, the daily close, Posist/Petpooja imports and Zomato/Swiggy reconciliation.
   All data lives in Supabase; the database's row-level rules decide who can see and change what. */
(function () {
"use strict";

var CFG = window.RL_CONFIG || {};
var sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true } });

/* ------------------------------------------------------------ helpers */
var $ = function (id) { return document.getElementById(id); };
function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
var INR = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
var INR2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function money(n) { if (n == null || n === "" || isNaN(n)) return "—"; n = Number(n); return (n < 0 ? "−₹" : "₹") + INR.format(Math.abs(Math.round(n))); }
function money2(n) { if (n == null || n === "" || isNaN(n)) return "—"; n = Number(n); return (n < 0 ? "−₹" : "₹") + INR2.format(Math.abs(n)); }
function signed(n) { if (n == null || isNaN(n)) return "—"; n = Math.round(Number(n)); if (Math.abs(n) < 1) return "₹0"; return (n > 0 ? "+₹" : "−₹") + INR.format(Math.abs(n)); }
function num(v) { if (v == null || v === "") return null; var n = Number(v); return isNaN(n) ? null : n; }
function istParts(d) {
  var p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false }).formatToParts(d || new Date());
  var o = {}; p.forEach(function (x) { o[x.type] = x.value; }); return o;
}
function todayIST() { var o = istParts(); return o.year + "-" + o.month + "-" + o.day; }
function addDays(iso, n) { var d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function niceDate(iso) { if (!iso) return "—"; var d = new Date(iso + "T12:00:00Z"); return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }); }
function shortDate(iso) { if (!iso) return "—"; var d = new Date(iso + "T12:00:00Z"); return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }); }
function ago(ts) {
  if (!ts) return ""; var s = (Date.now() - new Date(ts).getTime()) / 1000;
  if (s < 60) return "just now"; if (s < 3600) return Math.floor(s / 60) + " min ago"; if (s < 86400) return Math.floor(s / 3600) + " h ago";
  if (s < 86400 * 7) return Math.floor(s / 86400) + " d ago";
  return new Date(ts).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}
function stamp(ts) { return ts ? new Date(ts).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) : ""; }
var toastT; function toast(t) { var el = $("toast"); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(function () { el.hidden = true; }, 3200); }
function errText(e) { return (e && (e.message || e.error_description || e.details)) || "Something went wrong. Please try again."; }
function q(res) { if (res.error) throw res.error; return res.data; }
function csvDownload(name, rows) {
  var txt = rows.map(function (r) { return r.map(function (c) { c = c == null ? "" : String(c); return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(","); }).join("\n");
  var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + txt], { type: "text/csv" })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(function () { a.remove(); }, 100);
}
function label(s) { return String(s || "").replace(/_/g, " "); }

var ROLE_NAME = { owner: "Owner", head_manager: "Head manager", manager: "Manager", accountant: "Accountant", staff: "Staff" };
var AREAS = { kitchen: "Kitchen", bar: "Bar", service: "Service", guest: "Guest complaint", maintenance: "Maintenance", housekeeping: "Housekeeping", staff: "Staff / HR", supplies: "Supplies / stock", billing: "Billing / POS", other: "Other" };
var RESULT_NAME = { matched: "Matched", amount_mismatch: "Amount mismatch", awaiting_payout: "Awaiting payout", missing_payout: "Missing payout", not_in_pos: "Paid, not in POS", cancelled: "Cancelled" };

var S = { me: null, team: [], issues: [], counts: {}, tab: "issues", issueFilter: "active", aggPlat: "", close: null, closeDate: null, agg: [], imp: null };
function is() { var r = S.me && S.me.role; for (var i = 0; i < arguments.length; i++) if (arguments[i] === r) return true; return false; }
function finance() { return is("owner", "accountant"); }
function managerish() { return is("owner", "head_manager", "manager"); }

/* ------------------------------------------------------------ sign in */
function showSignedOut() { $("top").hidden = true; $("app").hidden = true; $("noAccess").hidden = true; $("signin").hidden = false; S.me = null; }
function boot(session) {
  if (!session) { showSignedOut(); return; }
  sb.rpc("ops_me").then(function (r) {
    if (r.error) throw r.error;
    var me = r.data || {};
    if (!me.role) { $("signin").hidden = true; $("app").hidden = true; $("top").hidden = true; $("noAccess").hidden = false;
      $("noAccessTxt").textContent = "This login (" + (session.user && session.user.email || "") + ") works, but it hasn't been given a role. Ask the owner to add you under Team."; return; }
    S.me = me;
    $("signin").hidden = true; $("noAccess").hidden = true; $("top").hidden = false; $("app").hidden = false;
    $("meName").textContent = me.name; $("meRole").textContent = ROLE_NAME[me.role] || me.role;
    document.querySelectorAll("#tabs [data-roles]").forEach(function (b) { b.hidden = b.dataset.roles.split(",").indexOf(me.role) < 0; });
    loadTeam().then(function () { route(); });
  }).catch(function (e) { showSignedOut(); $("siErr").textContent = errText(e); });
}
$("signinForm").addEventListener("submit", function (e) {
  e.preventDefault(); var b = $("siBtn"); b.disabled = true; $("siErr").textContent = "";
  sb.auth.signInWithPassword({ email: $("siEmail").value.trim(), password: $("siPass").value }).then(function (r) {
    b.disabled = false;
    if (r.error) { $("siErr").textContent = /invalid/i.test(r.error.message) ? "That email and password don't match. Check them, or ask the owner to reset your password." : errText(r.error); return; }
    $("siPass").value = ""; boot(r.data.session);
  });
});
function signOut() { sb.auth.signOut().then(function () { showSignedOut(); }); }
$("signOut").addEventListener("click", signOut); $("signOut2").addEventListener("click", signOut);

/* ------------------------------------------------------------ tabs */
function route() {
  var t = (location.hash || "#issues").slice(1);
  var btn = document.querySelector('#tabs [data-tab="' + t + '"]');
  if (!btn || btn.hidden) t = "issues";
  S.tab = t;
  if (!$("sheet").hidden) closeSheet();
  document.querySelectorAll("#tabs [data-tab]").forEach(function (b) { b.setAttribute("aria-selected", String(b.dataset.tab === t)); });
  document.querySelectorAll("[data-view]").forEach(function (v) { v.hidden = v.dataset.view !== t; });
  if (t === "issues") loadIssues();
  if (t === "close") openClose(S.closeDate || defaultCloseDate());
  if (t === "agg") loadAgg();
  if (t === "imports") loadImports();
  if (t === "team") renderTeam();
  window.scrollTo(0, 0);
}
document.querySelectorAll("#tabs [data-tab]").forEach(function (b) { b.addEventListener("click", function () { if (location.hash === "#" + b.dataset.tab) route(); else location.hash = b.dataset.tab; }); });
window.addEventListener("hashchange", function () { if (S.me) route(); });

/* ------------------------------------------------------------ team */
function loadTeam() {
  return sb.rpc("ops_team").then(function (r) { S.team = r.data || []; }).catch(function () { S.team = []; });
}
function renderTeam() {
  var owner = is("owner");
  $("teamAdd").hidden = !owner; $("teamEmailTh").hidden = !owner;
  loadTeam().then(function () {
    $("teamRows").innerHTML = S.team.map(function (m) {
      return "<tr><td>" + esc(m.name) + "</td><td>" + esc(ROLE_NAME[m.role] || m.role) + "</td>" + (owner ? "<td>" + esc(m.email || "") + "</td>" : "") +
        "<td class='r'>" + (owner && m.user_id !== S.me.user_id ? "<button class='btn ghost sm' type='button' data-edit='" + esc(m.email || "") + "' data-name='" + esc(m.name) + "' data-role='" + esc(m.role) + "'>Change</button> <button class='btn ghost sm' type='button' data-rm='" + esc(m.user_id) + "' data-nm='" + esc(m.name) + "'>Remove</button>" : "") + "</td></tr>";
    }).join("") || "<tr><td colspan='4' class='empty'>No one yet.</td></tr>";
  });
}
$("teamRows").addEventListener("click", function (e) {
  var b = e.target.closest("button"); if (!b) return;
  if (b.dataset.edit !== undefined) { $("tmEmail").value = b.dataset.edit; $("tmName").value = b.dataset.name; $("tmRole").value = b.dataset.role; $("tmName").focus(); return; }
  if (b.dataset.rm) {
    if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Confirm remove"; setTimeout(function () { b.dataset.armed = ""; b.textContent = "Remove"; }, 4000); return; }
    sb.rpc("ops_remove_member", { p_user: b.dataset.rm }).then(function (r) { if (r.error) return toast(errText(r.error)); toast(b.dataset.nm + " removed from the team"); renderTeam(); });
  }
});
$("teamForm").addEventListener("submit", function (e) {
  e.preventDefault(); $("tmMsg").className = "msg"; $("tmMsg").textContent = "";
  sb.rpc("ops_set_member", { p_email: $("tmEmail").value.trim(), p_name: $("tmName").value.trim(), p_role: $("tmRole").value }).then(function (r) {
    if (r.error) { $("tmMsg").className = "msg err"; $("tmMsg").textContent = errText(r.error); return; }
    $("tmMsg").className = "msg okm"; $("tmMsg").textContent = $("tmName").value.trim() + " saved as " + ROLE_NAME[$("tmRole").value] + ".";
    $("teamForm").reset(); renderTeam();
  });
});

/* ------------------------------------------------------------ issues */
Object.keys(AREAS).forEach(function (k) { var o = document.createElement("option"); o.value = k; o.textContent = AREAS[k]; $("issueArea").appendChild(o); });
function loadIssues() {
  $("issueList").classList.add("loading");
  return Promise.all([
    sb.from("ops_issues").select("*").order("updated_at", { ascending: false }).limit(1000),
    sb.from("ops_issue_comments").select("issue_id").eq("is_system", false).limit(10000)
  ]).then(function (res) {
    S.issues = q(res[0]) || []; S.counts = {};
    (q(res[1]) || []).forEach(function (c) { S.counts[c.issue_id] = (S.counts[c.issue_id] || 0) + 1; });
    renderIssues();
  }).catch(function (e) { $("issueList").innerHTML = "<div class='empty'>" + esc(errText(e)) + "</div>"; })
    .then(function () { $("issueList").classList.remove("loading"); });
}
function renderIssues() {
  var open = S.issues.filter(function (i) { return i.status === "open" || i.status === "in_progress"; });
  var week = addDays(todayIST(), -7);
  var urgent = open.filter(function (i) { return i.priority === "urgent" || i.priority === "high"; }).length;
  var mine = open.filter(function (i) { return i.assigned_to === S.me.user_id; }).length;
  var done7 = S.issues.filter(function (i) { return i.resolved_at && i.resolved_at.slice(0, 10) >= week; }).length;
  $("issueStats").innerHTML =
    stat("Open", open.length, open.filter(function (i) { return i.status === "in_progress"; }).length + " in progress") +
    stat("Urgent or high", urgent, "still open", urgent ? "bad" : "") +
    stat("Assigned to you", mine, "open") +
    stat("Resolved this week", done7, "last 7 days", "ok");
  var b = $("openBadge"); b.hidden = !urgent; b.textContent = urgent;

  var f = S.issueFilter, area = $("issueArea").value, who = $("issueMine").value, s = $("issueSearch").value.trim().toLowerCase();
  var list = S.issues.filter(function (i) {
    if (f === "active" && !(i.status === "open" || i.status === "in_progress")) return false;
    if (f === "resolved" && !(i.status === "resolved" || i.status === "closed")) return false;
    if (area && i.area !== area) return false;
    if (who === "me" && i.assigned_to !== S.me.user_id) return false;
    if (who === "raised" && i.created_by !== S.me.user_id) return false;
    if (who === "none" && i.assigned_to) return false;
    if (s && (i.title + " " + (i.details || "")).toLowerCase().indexOf(s) < 0) return false;
    return true;
  });
  var rank = { urgent: 0, high: 1, normal: 2, low: 3 };
  if (f === "active") list.sort(function (a, b) { return (rank[a.priority] - rank[b.priority]) || (b.updated_at > a.updated_at ? 1 : -1); });
  $("issueList").innerHTML = list.map(function (i) {
    var done = i.status === "resolved" || i.status === "closed";
    var overdue = i.due_date && !done && i.due_date < todayIST();
    return "<button type='button' class='issue p-" + i.priority + (done ? " done" : "") + "' data-id='" + i.id + "'><span class='bar'></span><span class='body'>" +
      "<span class='t1'>" + esc(i.title) + "</span><span class='meta'><span>" + esc(AREAS[i.area] || i.area) + "</span><span>Raised by " + esc(i.created_by_name || "—") + " · " + ago(i.created_at) + "</span>" +
      (i.assigned_name ? "<span>→ " + esc(i.assigned_name) + "</span>" : "<span>Unassigned</span>") +
      (i.due_date ? "<span" + (overdue ? " style='color:var(--bad);font-weight:600'" : "") + ">Due " + shortDate(i.due_date) + "</span>" : "") + "</span></span>" +
      "<span class='side'><span class='chip c-" + i.status + "'>" + label(i.status) + "</span>" + (i.priority !== "normal" ? "<span class='chip c-" + i.priority + "'>" + i.priority + "</span>" : "") +
      "<span class='cmt'>" + (S.counts[i.id] || 0) + " comment" + ((S.counts[i.id] || 0) === 1 ? "" : "s") + "</span></span></button>";
  }).join("") || "<div class='card empty'>" + (f === "active" ? "No open issues. Nice." : "Nothing here.") + "</div>";
}
function stat(k, v, s, cls) { return "<div class='stat " + (cls || "") + "'><div class='k'>" + k + "</div><div class='v'>" + v + "</div><div class='s'>" + (s || "") + "</div></div>"; }
$("issueStatusSeg").addEventListener("click", function (e) { var b = e.target.closest("button"); if (!b) return; S.issueFilter = b.dataset.v; this.querySelectorAll("button").forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); }); renderIssues(); });
["issueArea", "issueMine"].forEach(function (id) { $(id).addEventListener("change", renderIssues); });
$("issueSearch").addEventListener("input", renderIssues);
$("issueList").addEventListener("click", function (e) { var b = e.target.closest("[data-id]"); if (b) openIssue(Number(b.dataset.id)); });

function teamOptions(sel) {
  return "<option value=''>Nobody yet</option>" + S.team.map(function (m) { return "<option value='" + esc(m.user_id) + "'" + (m.user_id === sel ? " selected" : "") + ">" + esc(m.name) + " · " + esc(ROLE_NAME[m.role] || m.role) + "</option>"; }).join("");
}
function areaOptions(sel) { return Object.keys(AREAS).map(function (k) { return "<option value='" + k + "'" + (k === sel ? " selected" : "") + ">" + AREAS[k] + "</option>"; }).join(""); }
function prioOptions(sel) { return ["urgent", "high", "normal", "low"].map(function (k) { return "<option value='" + k + "'" + (k === sel ? " selected" : "") + ">" + k[0].toUpperCase() + k.slice(1) + "</option>"; }).join(""); }

function openSheet(title, html) { $("shTitle").textContent = title; $("shBody").innerHTML = html; $("sheet").hidden = false; document.body.style.overflow = "hidden"; }
function closeSheet() { $("sheet").hidden = true; document.body.style.overflow = ""; }
$("shClose").addEventListener("click", closeSheet);
$("sheet").addEventListener("click", function (e) { if (e.target === $("sheet")) closeSheet(); });
document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !$("sheet").hidden) closeSheet(); });

$("newIssueBtn").addEventListener("click", function () {
  openSheet("Raise an issue",
    "<form id='niForm' class='grid' style='gap:14px'>" +
    "<label class='f'><span>What's the issue?</span><input id='niTitle' maxlength='140' required placeholder='e.g. Bar fridge 2 not cooling'></label>" +
    "<div class='grid g2' style='gap:14px'><label class='f'><span>Area</span><select id='niArea'>" + areaOptions("other") + "</select></label>" +
    "<label class='f'><span>Priority</span><select id='niPrio'>" + prioOptions("normal") + "</select></label>" +
    "<label class='f'><span>Assign to</span><select id='niAssign'>" + teamOptions("") + "</select></label>" +
    "<label class='f'><span>Needed by</span><input type='date' id='niDue'></label></div>" +
    "<label class='f'><span>Details</span><textarea id='niDetails' maxlength='4000' placeholder='What happened, where, since when, what you have tried'></textarea></label>" +
    "<div class='row-f' style='justify-content:flex-end'><button class='btn' type='submit' id='niGo'>Raise issue</button></div><div class='msg err' id='niMsg'></div></form>");
  setTimeout(function () { $("niTitle").focus(); }, 50);
  $("niForm").addEventListener("submit", function (e) {
    e.preventDefault(); $("niGo").disabled = true;
    var row = { title: $("niTitle").value.trim(), area: $("niArea").value, priority: $("niPrio").value, details: $("niDetails").value.trim() || null, assigned_to: $("niAssign").value || null, due_date: $("niDue").value || null };
    if (row.title.length < 3) { $("niMsg").textContent = "Give the issue a short title."; $("niGo").disabled = false; return; }
    sb.from("ops_issues").insert(row).select().single().then(function (r) {
      $("niGo").disabled = false;
      if (r.error) { $("niMsg").textContent = errText(r.error); return; }
      toast("Issue raised"); S.issueFilter = "active"; loadIssues().then(function () { openIssue(r.data.id); });
    });
  });
});

function openIssue(id) {
  var i = S.issues.filter(function (x) { return x.id === id; })[0]; if (!i) return;
  var can = managerish() || i.created_by === S.me.user_id || i.assigned_to === S.me.user_id;
  var html =
    "<div class='row-f' style='gap:8px'><span class='chip c-" + i.status + "'>" + label(i.status) + "</span><span class='chip c-" + i.priority + "'>" + i.priority + "</span><span class='hint'>#" + i.id + " · " + esc(AREAS[i.area] || i.area) + "</span></div>" +
    (i.details ? "<div style='white-space:pre-wrap'>" + esc(i.details) + "</div>" : "") +
    "<dl class='kv'><dt>Raised by</dt><dd>" + esc(i.created_by_name || "—") + ", " + stamp(i.created_at) + "</dd>" +
    "<dt>Assigned to</dt><dd>" + esc(i.assigned_name || "Nobody yet") + "</dd>" +
    (i.due_date ? "<dt>Needed by</dt><dd>" + niceDate(i.due_date) + "</dd>" : "") +
    (i.resolved_at ? "<dt>Resolved</dt><dd>" + stamp(i.resolved_at) + "</dd>" : "") + "</dl>";
  if (can) {
    html += "<div class='card' style='background:#F7F9FC'><h3>Update</h3><div class='grid g2' style='gap:12px'>" +
      "<label class='f'><span>Status</span><select id='isStatus'>" + ["open", "in_progress", "resolved", "closed"].map(function (k) { return "<option value='" + k + "'" + (k === i.status ? " selected" : "") + ">" + label(k)[0].toUpperCase() + label(k).slice(1) + "</option>"; }).join("") + "</select></label>" +
      "<label class='f'><span>Priority</span><select id='isPrio'>" + prioOptions(i.priority) + "</select></label>" +
      "<label class='f'><span>Assigned to</span><select id='isAssign'>" + teamOptions(i.assigned_to) + "</select></label>" +
      "<label class='f'><span>Needed by</span><input type='date' id='isDue' value='" + (i.due_date || "") + "'></label></div>" +
      "<div class='row-f' style='justify-content:flex-end;margin-top:12px'>" + (is("owner") ? "<button class='btn ghost sm' type='button' id='isDel'>Delete issue</button>" : "") + "<button class='btn sm' type='button' id='isSave'>Save changes</button></div></div>";
  }
  html += "<div><h3>Comments</h3><div class='thread' id='thread'><div class='hint'>Loading…</div></div></div>" +
    "<form id='cmForm' class='grid' style='gap:10px'><label class='f'><span>Add a comment</span><textarea id='cmBody' maxlength='4000' placeholder='Update, question or what was done'></textarea></label>" +
    "<div class='row-f' style='justify-content:flex-end'>" + (can && i.status !== "resolved" && i.status !== "closed" ? "<button class='btn ghost' type='button' id='cmResolve'>Comment and resolve</button>" : "") + "<button class='btn' type='submit' id='cmGo'>Comment</button></div><div class='msg err' id='cmMsg'></div></form>";
  openSheet(i.title, html);
  loadThread(id);
  if (can) {
    $("isSave").addEventListener("click", function () {
      var upd = { status: $("isStatus").value, priority: $("isPrio").value, assigned_to: $("isAssign").value || null, due_date: $("isDue").value || null };
      updateIssue(id, upd, "Saved");
    });
    var del = $("isDel");
    if (del) del.addEventListener("click", function () {
      if (del.dataset.armed !== "1") { del.dataset.armed = "1"; del.textContent = "Tap again to delete"; return; }
      sb.from("ops_issues").delete().eq("id", id).then(function (r) { if (r.error) return toast(errText(r.error)); closeSheet(); toast("Issue deleted"); loadIssues(); });
    });
  }
  $("cmForm").addEventListener("submit", function (e) { e.preventDefault(); addComment(id, false); });
  var rs = $("cmResolve"); if (rs) rs.addEventListener("click", function () { addComment(id, true); });
}
function updateIssue(id, upd, msg) {
  return sb.from("ops_issues").update(upd).eq("id", id).select().then(function (r) {
    if (r.error) { toast(errText(r.error)); return; }
    if (!r.data || !r.data.length) { toast("You can't change this issue."); return; }
    toast(msg); return loadIssues().then(function () { openIssue(id); });
  });
}
function loadThread(id) {
  sb.from("ops_issue_comments").select("*").eq("issue_id", id).order("created_at", { ascending: true }).then(function (r) {
    if (r.error) { $("thread").innerHTML = "<div class='msg err'>" + esc(errText(r.error)) + "</div>"; return; }
    $("thread").innerHTML = (r.data || []).map(function (c) {
      return "<div class='cm" + (c.is_system ? " sys" : "") + "'><div class='w'><b>" + esc(c.author_name || "Team") + "</b> · " + stamp(c.created_at) + "</div><div class='tx'>" + esc(c.body) + "</div></div>";
    }).join("") || "<div class='hint'>No comments yet.</div>";
  });
}
function addComment(id, resolve) {
  var body = $("cmBody").value.trim(); $("cmMsg").textContent = "";
  if (!body) { $("cmMsg").textContent = "Write a comment first."; return; }
  $("cmGo").disabled = true;
  sb.from("ops_issue_comments").insert({ issue_id: id, body: body }).then(function (r) {
    $("cmGo").disabled = false;
    if (r.error) { $("cmMsg").textContent = errText(r.error); return; }
    $("cmBody").value = "";
    if (resolve) updateIssue(id, { status: "resolved" }, "Resolved");
    else { S.counts[id] = (S.counts[id] || 0) + 1; loadThread(id); renderIssues(); }
  });
}
setInterval(function () { if (S.me && S.tab === "issues" && !document.hidden && $("sheet").hidden) loadIssues(); }, 90000);

/* ------------------------------------------------------------ daily close */
var MODES = [
  { k: "cash", n: "Cash" }, { k: "card", n: "Card" }, { k: "upi", n: "UPI" },
  { k: "zomato_pay", n: "Zomato / District pay", f: "zomato_pay_settled" }, { k: "eazydiner", n: "EazyDiner pay", f: "eazydiner_settled" },
  { k: "dineout", n: "Swiggy Dineout pay", f: "dineout_settled" }
];
var CLOSE_FIELDS = ["opening_float", "cash_counted", "cash_expenses", "cash_deposited", "card_settled", "upi_settled", "zomato_pay_settled", "eazydiner_settled", "dineout_settled"];
function defaultCloseDate() { var o = istParts(); var t = todayIST(); return Number(o.hour) < 14 ? addDays(t, -1) : t; }
$("closeDate").addEventListener("change", function () { if (this.value) openClose(this.value); });

function openClose(d) {
  S.closeDate = d; $("closeDate").value = d; $("closeMsg").textContent = "";
  var fin = finance();
  document.querySelectorAll("#closeForm .fin").forEach(function (x) { x.hidden = !fin; });
  return Promise.all([
    fin ? sb.from("ops_daily_expected").select("*").eq("business_date", d).maybeSingle() : Promise.resolve({ data: null }),
    sb.from("ops_daily_close").select("*").eq("business_date", d).maybeSingle()
  ]).then(function (res) {
    var exp = q(res[0]), row = q(res[1]);
    S.close = { exp: exp, row: row };
    var f = $("closeForm");
    CLOSE_FIELDS.forEach(function (k) { f.elements[k].value = row && row[k] != null ? Number(row[k]) : ""; });
    f.elements.credit_notes.value = row && row.credit_notes || ""; f.elements.notes.value = row && row.notes || "";
    if (!row) {
      // carry yesterday's closing cash forward as today's float, if known
      sb.from("ops_daily_close").select("cash_counted,cash_deposited").eq("business_date", addDays(d, -1)).maybeSingle().then(function (p) {
        if (p.data && p.data.cash_counted != null && f.elements.opening_float.value === "") f.elements.opening_float.value = Math.round((Number(p.data.cash_counted) - Number(p.data.cash_deposited || 0)) * 100) / 100;
        renderClose();
      });
    }
    renderClose(); loadCloseDays();
  }).catch(function (e) { $("closeMsg").className = "msg err"; $("closeMsg").textContent = errText(e); });
}
function closeVals() {
  var f = $("closeForm"), v = {};
  CLOSE_FIELDS.forEach(function (k) { var s = String(f.elements[k].value).replace(/[₹,\s]/g, ""); v[k] = s === "" ? null : Number(s); });
  return v;
}
function renderClose() {
  var c = S.close || {}, e = c.exp, row = c.row, v = closeVals(), fin = finance();
  var status = row ? row.status : "draft";
  $("closeStatus").className = "chip c-" + status; $("closeStatus").textContent = status;
  $("closeStamp").textContent = row ? (row.status === "approved" ? "Approved by " + (row.approved_by_name || "") + ", " + stamp(row.approved_at) : row.status === "submitted" ? "Submitted by " + (row.submitted_by_name || "") + ", " + stamp(row.submitted_at) : "Last saved by " + (row.updated_by_name || "") + ", " + stamp(row.updated_at)) : "Not started";
  var locked = status === "approved" && !fin;
  $("closeForm").querySelectorAll("input,textarea").forEach(function (x) { x.disabled = locked; });
  $("closeSave").hidden = locked; $("closeSubmit").hidden = locked || status !== "draft";
  $("closeApprove").hidden = !fin || status === "approved"; $("closeReopen").hidden = !fin || status !== "approved";

  $("closeNoPos").hidden = !fin || !!e;
  $("closeNoPosAct").innerHTML = fin ? "<a href='#imports'>Import the Posist bill-wise report</a> for " + niceDate(S.closeDate) + "." : "";
  if (!fin) {
    $("closeStats").innerHTML = "<div class='card' style='grid-column:1/-1'>Enter the night's cash count and submit. The POS figures and the reconciliation are visible to the accountant and owner.</div>";
    $("closeRecon").innerHTML = "<tr><td colspan='4' class='empty'>Visible to the accountant and owner.</td></tr>"; $("closeExtra").innerHTML = ""; return;
  }
  e = e || { bills: 0, total: 0, gross: 0, discount: 0, tax: 0, comp_value: 0, cancelled: 0, complimentary: 0 };
  $("closeStats").innerHTML =
    stat("POS sales", money(e.total), (e.bills || 0) + " bills · net of " + money(e.discount) + " discounts") +
    stat("Taxes", money(e.tax), "on " + money(e.gross) + " gross") +
    stat("Delivery orders", money(Number(e.zomato_orders || 0) + Number(e.swiggy_orders || 0)), "Zomato " + money(e.zomato_orders) + " · Swiggy " + money(e.swiggy_orders)) +
    stat("Comps and cancellations", (e.complimentary || 0) + " / " + (e.cancelled || 0), money(e.comp_value) + " complimentary", (e.cancelled || 0) > 0 ? "warn" : "");
  var rows = [], totDiff = 0;
  MODES.forEach(function (m) {
    var expV = Number(e[m.k] || 0), act;
    if (m.k === "cash") act = v.cash_counted == null ? null : v.cash_counted - (v.opening_float || 0) + (v.cash_expenses || 0);
    else act = v[m.f || (m.k + "_settled")];
    if (!expV && act == null) return;
    var d = act == null ? null : act - expV; if (d != null) totDiff += d;
    var flag = d == null ? "<span class='flag' style='color:var(--muted)'>not entered</span>" : Math.abs(d) < 1 ? "<span class='flag pos'>OK</span>" : d < 0 ? "<span class='flag neg'>short " + money(-d) + "</span>" : "<span class='flag' style='color:var(--warn)'>over " + money(d) + "</span>";
    rows.push("<tr><td>" + m.n + (m.k === "cash" ? "<div class='hint'>counted − float + paid out</div>" : "") + "</td><td class='r num'>" + money(expV) + "</td><td class='r num'>" + (act == null ? "—" : money(act)) + "</td><td class='r diff num'>" + flag + "</td></tr>");
  });
  ["credit", "aggregator", "other"].forEach(function (k) {
    if (Number(e[k] || 0)) rows.push("<tr><td>" + { credit: "Credit (to collect)", aggregator: "Zomato / Swiggy delivery", other: "Other / split" }[k] + "</td><td class='r num'>" + money(e[k]) + "</td><td class='r hint' colspan='2'>" + { credit: "see credit notes", aggregator: "<a href='#agg'>reconcile on Zomato & Swiggy</a>", other: "check in Posist" }[k] + "</td></tr>");
  });
  $("closeRecon").innerHTML = rows.join("") || "<tr><td colspan='4' class='empty'>No POS figures or settlements for this day yet.</td></tr>";
  var drawer = (v.opening_float || 0) + Number(e.cash || 0) - (v.cash_expenses || 0);
  $("closeExtra").innerHTML = "<dt>Cash that should be in the drawer</dt><dd class='num'>" + money(drawer) + "</dd>" +
    (v.cash_counted != null ? "<dt>Cash left after deposit</dt><dd class='num'>" + money(v.cash_counted - (v.cash_deposited || 0)) + "</dd>" : "") +
    "<dt>Net difference</dt><dd class='num " + (totDiff < -1 ? "neg" : totDiff > 1 ? "" : "pos") + "'>" + signed(totDiff) + "</dd>";
}
$("closeForm").addEventListener("input", function () { renderClose(); });
function saveClose(status) {
  var v = closeVals(), f = $("closeForm"), cur = S.close && S.close.row;
  var row = { business_date: S.closeDate, credit_notes: f.elements.credit_notes.value.trim() || null, notes: f.elements.notes.value.trim() || null, status: status || (cur ? cur.status : "draft") };
  CLOSE_FIELDS.forEach(function (k) { if (k === "opening_float" || k === "cash_expenses" || k === "cash_deposited") row[k] = v[k] || 0; else row[k] = v[k]; });
  if (!finance()) { ["card_settled", "upi_settled", "zomato_pay_settled", "eazydiner_settled", "dineout_settled"].forEach(function (k) { if (cur) row[k] = cur[k]; else delete row[k]; }); }
  if (status === "submitted" && v.cash_counted == null) { $("closeMsg").className = "msg err"; $("closeMsg").textContent = "Enter the cash counted before submitting."; return; }
  $("closeMsg").className = "msg"; $("closeMsg").textContent = "Saving…";
  sb.from("ops_daily_close").upsert(row, { onConflict: "business_date" }).select().single().then(function (r) {
    if (r.error) { $("closeMsg").className = "msg err"; $("closeMsg").textContent = errText(r.error); return; }
    S.close.row = r.data; $("closeMsg").className = "msg okm";
    $("closeMsg").textContent = { draft: "Saved.", submitted: "Submitted to the accountant.", approved: "Day approved." }[r.data.status] || "Saved.";
    renderClose(); loadCloseDays();
  });
}
$("closeSave").addEventListener("click", function () { saveClose(); });
$("closeSubmit").addEventListener("click", function () { saveClose("submitted"); });
$("closeApprove").addEventListener("click", function () { saveClose("approved"); });
$("closeReopen").addEventListener("click", function () { saveClose("submitted"); });

function loadCloseDays() {
  var to = todayIST(), from = addDays(to, -34), fin = finance();
  Promise.all([
    fin ? sb.from("ops_daily_expected").select("*").gte("business_date", from).lte("business_date", to) : Promise.resolve({ data: [] }),
    sb.from("ops_daily_close").select("*").gte("business_date", from).lte("business_date", to)
  ]).then(function (res) {
    var E = {}, C = {}; (q(res[0]) || []).forEach(function (r) { E[r.business_date] = r; }); (q(res[1]) || []).forEach(function (r) { C[r.business_date] = r; });
    var out = [], csv = [["Date", "Bills", "POS total", "POS cash", "Cash counted", "Opening float", "Paid out", "Cash difference", "POS card", "Card settled", "Card difference", "POS UPI", "UPI settled", "UPI difference", "Status", "Notes"]];
    var known = Object.keys(E).concat(Object.keys(C)).sort();
    if (known.length && known[0] > from) from = known[0];
    if (!known.length) from = to;
    for (var d = to; d >= from; d = addDays(d, -1)) {
      var e = E[d], c = C[d]; if (!e && !c) { if (d < to) out.push("<tr class='click' data-d='" + d + "'><td>" + shortDate(d) + "</td><td class='r hint' colspan='5'>—</td><td><span class='chip c-none'>Not closed</span></td></tr>"); continue; }
      var cd = c && c.cash_counted != null && e ? Number(c.cash_counted) - Number(c.opening_float || 0) + Number(c.cash_expenses || 0) - Number(e.cash || 0) : null;
      var kd = c && c.card_settled != null && e ? Number(c.card_settled) - Number(e.card || 0) : null;
      var ud = c && c.upi_settled != null && e ? Number(c.upi_settled) - Number(e.upi || 0) : null;
      var cell = function (x) { return x == null ? "<td class='r hint'>—</td>" : "<td class='r num " + (x < -1 ? "neg" : x > 1 ? "" : "pos") + "'>" + signed(x) + "</td>"; };
      out.push("<tr class='click' data-d='" + d + "'><td>" + shortDate(d) + "</td><td class='r num'>" + (e ? e.bills : "—") + "</td><td class='r num'>" + (e ? money(e.total) : "—") + "</td>" + cell(cd) + cell(kd) + cell(ud) + "<td><span class='chip c-" + (c ? c.status : "none") + "'>" + (c ? c.status : "Not closed") + "</span></td></tr>");
      csv.push([d, e ? e.bills : "", e ? e.total : "", e ? e.cash : "", c ? c.cash_counted : "", c ? c.opening_float : "", c ? c.cash_expenses : "", cd == null ? "" : cd.toFixed(2), e ? e.card : "", c ? c.card_settled : "", kd == null ? "" : kd.toFixed(2), e ? e.upi : "", c ? c.upi_settled : "", ud == null ? "" : ud.toFixed(2), c ? c.status : "not closed", c ? c.notes || "" : ""]);
    }
    $("closeDays").innerHTML = out.join("") || "<tr><td colspan='7' class='empty'>Nothing yet.</td></tr>";
    S.closeCsv = csv;
  });
}
$("closeDays").addEventListener("click", function (e) { var tr = e.target.closest("[data-d]"); if (tr) { openClose(tr.dataset.d); window.scrollTo({ top: 0, behavior: "smooth" }); } });
$("closeExport").addEventListener("click", function () { if (S.closeCsv) csvDownload("romeo-lane-daily-close-" + todayIST() + ".csv", S.closeCsv); });

/* ------------------------------------------------------------ zomato & swiggy */
(function () { var t = todayIST(); $("aggTo").value = t; $("aggFrom").value = addDays(t, -30); })();
["aggFrom", "aggTo", "aggResult"].forEach(function (id) { $(id).addEventListener("change", function () { id === "aggResult" ? renderAgg() : loadAgg(); }); });
$("aggPlat").addEventListener("click", function (e) { var b = e.target.closest("button"); if (!b) return; S.aggPlat = b.dataset.v; this.querySelectorAll("button").forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); }); renderAgg(); });

function loadAgg() {
  $("aggRows").innerHTML = "<tr><td colspan='11' class='empty'>Loading…</td></tr>";
  var from = $("aggFrom").value, to = $("aggTo").value, all = [], page = 0, size = 1000;
  function next() {
    return sb.from("ops_aggregator_recon").select("*").gte("order_date", from).lte("order_date", to).order("order_date", { ascending: false }).range(page * size, page * size + size - 1).then(function (r) {
      var d = q(r) || []; all = all.concat(d); page++;
      if (d.length === size && page < 20) return next();
    });
  }
  next().then(function () { S.agg = all; renderAgg(); }).catch(function (e) { $("aggRows").innerHTML = "<tr><td colspan='11' class='empty'>" + esc(errText(e)) + "</td></tr>"; });
}
function renderAgg() {
  var plat = S.aggPlat, res = $("aggResult").value;
  var rows = S.agg.filter(function (r) { return !plat || r.platform === plat; });
  // summaries
  $("aggSummary").innerHTML = ["zomato", "swiggy"].filter(function (p) { return !plat || p === plat; }).map(function (p) {
    var R = rows.filter(function (r) { return r.platform === p; });
    var s = { pos: 0, posN: 0, val: 0, com: 0, ded: 0, net: 0, paidN: 0, out: 0, outN: 0, mm: 0, mmN: 0, nip: 0, nipN: 0 };
    R.forEach(function (r) {
      if (r.pos_total != null && r.result !== "cancelled") { s.pos += Number(r.pos_total); s.posN++; }
      if (r.net_payout != null) { s.val += Number(r.order_value || 0); s.com += Number(r.commission || 0); s.ded += Number(r.deductions || 0); s.net += Number(r.net_payout || 0); s.paidN++; }
      if (r.result === "awaiting_payout" || r.result === "missing_payout") { s.out += Number(r.pos_total || 0); s.outN++; }
      if (r.result === "amount_mismatch") { s.mm += Number(r.difference || 0); s.mmN++; }
      if (r.result === "not_in_pos") { s.nip += Number(r.order_value || 0); s.nipN++; }
    });
    var cut = s.val ? (s.com + s.ded) / s.val * 100 : 0;
    var missing = R.filter(function (r) { return r.result === "missing_payout"; }).length;
    return "<div class='card'><div class='row-f' style='justify-content:space-between;align-items:center;margin-bottom:12px'><h2 style='margin:0'>" + (p === "zomato" ? "Zomato" : "Swiggy") + "</h2><span class='hint'>" + niceDate($("aggFrom").value) + " – " + niceDate($("aggTo").value) + "</span></div>" +
      "<div class='grid g3' style='gap:10px'>" +
      stat("Billed in POS", money(s.pos), s.posN + " orders") +
      stat("Received", money(s.net), s.paidN + " orders paid") +
      stat("Platform's cut", cut ? cut.toFixed(1) + "%" : "—", money(s.com) + " commission · " + money(s.ded) + " other") +
      stat("Still to come", money(s.out), s.outN + " orders" + (missing ? " · " + missing + " overdue" : ""), missing ? "bad" : (s.outN ? "warn" : "")) +
      stat("Amount mismatches", s.mmN, s.mmN ? signed(s.mm) + " POS vs platform" : "none", s.mmN ? "bad" : "ok") +
      stat("Paid, not in POS", s.nipN, s.nipN ? money(s.nip) + " not billed" : "none", s.nipN ? "bad" : "ok") +
      "</div></div>";
  }).join("");
  // payouts by UTR
  var U = {};
  rows.forEach(function (r) { if (r.net_payout == null) return; var k = r.platform + "|" + (r.utr || "") + "|" + (r.payout_date || ""); var u = U[k] || (U[k] = { p: r.platform, utr: r.utr, d: r.payout_date, n: 0, val: 0, com: 0, ded: 0, net: 0 }); u.n++; u.val += Number(r.order_value || 0); u.com += Number(r.commission || 0); u.ded += Number(r.deductions || 0); u.net += Number(r.net_payout || 0); });
  var us = Object.keys(U).map(function (k) { return U[k]; }).sort(function (a, b) { return (b.d || "") > (a.d || "") ? 1 : -1; });
  $("aggUtr").innerHTML = us.map(function (u) {
    return "<tr><td>" + (u.p === "zomato" ? "Zomato" : "Swiggy") + "</td><td>" + (u.d ? shortDate(u.d) : "<span class='hint'>not in report</span>") + "</td><td>" + esc(u.utr || "—") + "</td><td class='r num'>" + u.n + "</td><td class='r num'>" + money2(u.val) + "</td><td class='r num'>" + money2(u.com) + "</td><td class='r num'>" + money2(u.ded) + "</td><td class='r num'><b>" + money2(u.net) + "</b></td></tr>";
  }).join("") || "<tr><td colspan='8' class='empty'>No payout reports imported for these dates yet. <a href='#imports'>Import one</a>.</td></tr>";
  // order rows
  var list = rows.filter(function (r) { if (!res) return true; if (res === "problems") return ["amount_mismatch", "missing_payout", "not_in_pos"].indexOf(r.result) >= 0; return r.result === res; });
  var shown = list.slice(0, 1500);
  $("aggRows").innerHTML = shown.map(function (r) {
    return "<tr><td class='num'>" + shortDate(r.order_date) + "</td><td>" + (r.platform === "zomato" ? "Zomato" : "Swiggy") + "</td><td class='num'>" + esc(r.order_id) + "</td><td>" + esc(r.bill_no || "—") + "</td>" +
      "<td class='r num'>" + money2(r.pos_total) + "</td><td class='r num'>" + money2(r.order_value) + "</td><td class='r num'>" + money2(r.commission) + "</td><td class='r num'>" + money2(r.deductions) + "</td><td class='r num'>" + money2(r.net_payout) + "</td>" +
      "<td class='num'>" + (r.payout_date ? shortDate(r.payout_date) : "—") + "</td><td><span class='chip c-" + r.result + "'>" + (RESULT_NAME[r.result] || r.result) + "</span>" + (r.result === "amount_mismatch" ? " <span class='hint num'>" + signed(r.difference) + "</span>" : "") + "</td></tr>";
  }).join("") || "<tr><td colspan='11' class='empty'>No orders for these dates. Import the Posist report and the platform payout reports.</td></tr>";
  $("aggCount").textContent = list.length > shown.length ? "Showing " + shown.length + " of " + list.length + " orders. Export CSV for all." : list.length + " orders.";
  S.aggList = list;
}
$("aggExport").addEventListener("click", function () {
  var rows = [["Order date", "Platform", "Order ID", "POS bill", "POS total", "Platform order value", "Commission", "Deductions", "Net payout", "Payout date", "UTR", "Result", "Difference"]];
  (S.aggList || []).forEach(function (r) { rows.push([r.order_date, r.platform, r.order_id, r.bill_no, r.pos_total, r.order_value, r.commission, r.deductions, r.net_payout, r.payout_date, r.utr, RESULT_NAME[r.result] || r.result, r.difference]); });
  csvDownload("romeo-lane-zomato-swiggy-" + $("aggFrom").value + "-to-" + $("aggTo").value + ".csv", rows);
});

/* ------------------------------------------------------------ imports */
function nh(s) { return String(s == null ? "" : s).toLowerCase().replace(/[₹₹()\[\]{}.:#*_\-\/]+/g, " ").replace(/\s+/g, " ").trim(); }
var POS_FIELDS = [
  { k: "date", n: "Bill date", req: true, a: ["date", "bill date", "invoice date", "business date", "order date", "created date", "created on", "bill created date", "settlement date", "day"] },
  { k: "bill_no", n: "Bill number", req: true, a: ["bill no", "bill number", "invoice no", "invoice number", "bill", "invoice", "bill id", "receipt no", "receipt number", "serial no"] },
  { k: "time", n: "Time", a: ["time", "bill time", "created time", "order time", "settled time", "invoice time"] },
  { k: "order_type", n: "Order type", a: ["order type", "type", "tab type", "service type", "bill type", "order mode"] },
  { k: "channel", n: "Order source", a: ["order source", "source", "channel", "aggregator", "online order source", "partner", "online partner", "order from", "sub order type", "platform"] },
  { k: "agg_id", n: "Zomato / Swiggy order ID", a: ["online order id", "aggregator order id", "zomato order id", "swiggy order id", "external order id", "partner order id", "third party order id", "online order no", "ext order id", "order id"] },
  { k: "gross", n: "Gross / sub-total", a: ["sub total", "subtotal", "gross amount", "gross", "gross sales", "item total", "my amount", "amount before tax", "taxable amount", "net sales", "sales"] },
  { k: "discount", n: "Discount", a: ["discount", "total discount", "discount amount", "discounts", "bill discount"] },
  { k: "tax", n: "Tax (one or more columns)", multi: true, a: ["tax", "total tax", "taxes", "gst", "tax amount", "total gst"], rx: /\b(cgst|sgst|igst|vat|gst)\b/ },
  { k: "total", n: "Bill total", a: ["grand total", "total", "net amount", "bill amount", "final total", "total amount", "amount payable", "invoice total", "bill total", "net payable", "invoice amount", "round off total"] },
  { k: "pay_mode", n: "Payment mode (text)", a: ["payment mode", "payment type", "settlement mode", "mode of payment", "payment", "settlement type", "tender", "payment method", "paid by", "settlement"] },
  { k: "pay_cols", n: "Payment amount columns", multi: true, rx: /^(cash|card|cards|upi|credit card|debit card|paytm|gpay|google pay|phonepe|phone pe|zomato pay|district|eazydiner|eazy diner|dineout|swiggy dineout|due|credit|on account|wallet|online|other)( amount| payment| settlement)?$/ },
  { k: "status", n: "Bill status", a: ["status", "bill status", "order status", "invoice status", "is cancelled", "cancelled"] }
];
var PAY_FIELDS = [
  { k: "order_id", n: "Order ID", req: true, a: ["order id", "order no", "order number", "zomato order id", "swiggy order id", "order", "orderid"] },
  { k: "order_date", n: "Order date", a: ["order date", "order placed date", "order time", "order placed at", "order created date", "date", "ordered at", "order placed on"] },
  { k: "order_value", n: "Order value (customer bill)", a: ["order value", "customer payable", "bill value", "total order value", "order total", "gross order value", "customer paid amount", "bill amount", "order amount", "total customer payable", "net bill value", "customer bill value"] },
  { k: "commission", n: "Commission (one or more columns)", multi: true, a: ["commission", "total commission", "commission amount"], rx: /commission|platform fee|service fee|service charge/ },
  { k: "deductions", n: "Other deductions (TDS, TCS, PG, ads…)", multi: true, rx: /\b(tds|tcs)\b|gateway|pg (fee|charge)|payment mechanism|collection charge|\bads?\b|advert|marketing|penalt|recover|deduction|long distance|cancellation charge|convenience/ },
  { k: "net_payout", n: "Net payout", a: ["net payout", "net amount", "payout amount", "final payout", "net receivable", "amount payable to restaurant", "settlement amount", "net payable", "net settlement", "payout", "net payable amount", "amount credited"] },
  { k: "payout_date", n: "Payout date", a: ["payout date", "settlement date", "utr date", "transfer date", "payment date", "paid on", "settled on", "credited on"] },
  { k: "utr", n: "UTR / bank reference", a: ["utr", "utr number", "utr no", "bank reference", "reference no", "bank utr", "transaction id", "neft reference", "payment reference"] },
  { k: "status", n: "Order status", a: ["order status", "status", "state"] }
];
function fieldsFor(kind) { return kind === "zomato" || kind === "swiggy" ? PAY_FIELDS : POS_FIELDS; }

function loadXLSX() {
  if (window.XLSX) return Promise.resolve();
  return new Promise(function (ok, bad) { var s = document.createElement("script"); s.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js"; s.onload = ok; s.onerror = function () { bad(new Error("Couldn't load the Excel reader. Check the internet connection.")); }; document.head.appendChild(s); });
}
var drop = $("drop");
["dragenter", "dragover"].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add("over"); }); });
["dragleave", "drop"].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove("over"); }); });
drop.addEventListener("drop", function (e) { if (e.dataTransfer.files[0]) readFile(e.dataTransfer.files[0]); });
$("impFile").addEventListener("change", function () { if (this.files[0]) readFile(this.files[0]); this.value = ""; });
$("impCancel").addEventListener("click", function () { S.imp = null; $("impMapCard").hidden = true; $("impKind").value = "auto"; });

function impMsg(t, cls) { $("impMsg").className = "msg " + (cls || ""); $("impMsg").innerHTML = t; }
function readFile(file) {
  impMsg("Reading " + esc(file.name) + "…"); $("impMapCard").hidden = true;
  loadXLSX().then(function () { return file.arrayBuffer(); }).then(function (buf) {
    var wb = XLSX.read(buf, { type: "array", cellDates: true, raw: false });
    var best = null;
    wb.SheetNames.forEach(function (sn) {
      var aoa = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: "" });
      for (var r = 0; r < Math.min(aoa.length, 30); r++) {
        var hdr = aoa[r].map(nh);
        ["pos", "pay"].forEach(function (grp) {
          var F = grp === "pos" ? POS_FIELDS : PAY_FIELDS, sc = 0;
          F.forEach(function (f) { if (guessCol(hdr, f).length) sc += f.req ? 3 : 1; });
          if (!best || sc > best.score) best = { score: sc, grp: grp, sheet: sn, hdrRow: r, aoa: aoa };
        });
      }
    });
    if (!best || best.score < 4) throw new Error("Couldn't find a header row with bill or order columns in this file. Make sure it's the bill-wise sales report (Posist/Petpooja) or the order-wise payout report (Zomato/Swiggy).");
    var hay = (file.name + " " + best.sheet + " " + best.aoa.slice(0, best.hdrRow + 1).map(function (r) { return r.join(" "); }).join(" ")).toLowerCase();
    var kind = $("impKind").value;
    var want = kind === "auto" ? null : (kind === "zomato" || kind === "swiggy" ? "pay" : "pos");
    if (want && want !== best.grp) {
      throw new Error(want === "pos" ? "This file has order and payout columns, not bill columns. It looks like a Zomato or Swiggy payout report: set \u201cThis file is\u201d to that, or to Detect automatically." : "This file has bill columns, not payout columns. It looks like a Posist or Petpooja sales report: set \u201cThis file is\u201d to that, or to Detect automatically.");
    }
    if (kind === "auto") {
      if (best.grp === "pos") kind = /petpooja/.test(hay) ? "petpooja" : "posist";
      else kind = /swiggy/.test(hay) && !/zomato/.test(hay) ? "swiggy" : /zomato/.test(hay) && !/swiggy/.test(hay) ? "zomato" : null;
      if (!kind) throw new Error("This looks like a payout report, but the file doesn't say whether it's Zomato or Swiggy. Choose the type above and add the file again.");
    }
    var headers = best.aoa[best.hdrRow].map(function (h, i) { return String(h || "").trim() || ("Column " + (i + 1)); });
    var data = best.aoa.slice(best.hdrRow + 1).filter(function (r) { return r.some(function (c) { return c !== "" && c != null; }); });
    S.imp = { file: file.name, kind: kind, sheet: best.sheet, headers: headers, rows: data, map: {} };
    var F = fieldsFor(kind), hN = headers.map(nh), saved = {};
    try { saved = JSON.parse(localStorage.getItem("rl-ops-map-" + kind) || "{}"); } catch (e) { saved = {}; }
    var used = {};
    F.forEach(function (f) {
      var s = saved[f.k];
      var savedIdx = (s || []).map(function (name) { return headers.indexOf(name); }).filter(function (i) { return i >= 0; });
      var idx = savedIdx.length || (s && s.length === 0) ? savedIdx : guessCol(hN, f, used);
      if (!f.multi) idx = idx.slice(0, 1);
      idx.forEach(function (i) { if (!f.multi) used[i] = 1; });
      S.imp.map[f.k] = idx;
    });
    // payment columns and tax columns must not re-use a column claimed by a single field
    ["pay_cols", "tax", "commission", "deductions"].forEach(function (k) { if (S.imp.map[k]) S.imp.map[k] = S.imp.map[k].filter(function (i) { return !Object.keys(S.imp.map).some(function (o) { return o !== k && !fieldDef(o).multi && S.imp.map[o][0] === i; }); }); });
    if (S.imp.map.deductions && S.imp.map.commission) S.imp.map.deductions = S.imp.map.deductions.filter(function (i) { return S.imp.map.commission.indexOf(i) < 0; });
    $("impKind").value = kind;
    impMsg("");
    renderMap();
  }).catch(function (e) { impMsg(esc(errText(e)), "err"); });
}
function fieldDef(k) { var F = fieldsFor(S.imp.kind); for (var i = 0; i < F.length; i++) if (F[i].k === k) return F[i]; return {}; }
function guessCol(hN, f, used) {
  used = used || {};
  if (f.multi) {
    var out = [];
    if (f.a) f.a.forEach(function (a) { var i = hN.indexOf(a); if (i >= 0 && !used[i] && out.indexOf(i) < 0) out.push(i); });
    if (f.k === "commission" || f.k === "deductions") {
      // prefer a 'total …' column if the report has one, to avoid counting parts twice
      var tot = hN.map(function (h, i) { return /^total/.test(h) && f.rx.test(h) && !/tax|gst/.test(h.replace(/commission/, "")) ? i : -1; }).filter(function (i) { return i >= 0; });
      if (tot.length) return tot;
    }
    if (f.rx) hN.forEach(function (h, i) { if (h && f.rx.test(h) && !used[i] && out.indexOf(i) < 0 && !/net|payable|total payout|order value|customer/.test(h)) out.push(i); });
    if (f.k === "tax") { var single = out.filter(function (i) { return /^(tax|total tax|taxes|gst|tax amount|total gst)$/.test(hN[i]); }); if (single.length) return single.slice(0, 1); }
    return out;
  }
  for (var j = 0; j < f.a.length; j++) { var i2 = hN.indexOf(f.a[j]); if (i2 >= 0 && !used[i2]) return [i2]; }
  for (var k = 0; k < f.a.length; k++) { for (var m = 0; m < hN.length; m++) if (!used[m] && hN[m] && (hN[m].indexOf(f.a[k]) === 0 || hN[m].slice(-f.a[k].length) === f.a[k]) && f.a[k].length >= 4) return [m]; }
  return [];
}
function renderMap() {
  var I = S.imp, F = fieldsFor(I.kind);
  $("impTitle").textContent = { posist: "Posist bills", petpooja: "Petpooja bills", zomato: "Zomato payouts", swiggy: "Swiggy payouts" }[I.kind] + " · check the columns";
  $("impSheet").textContent = I.file + " · sheet " + I.sheet + " · " + I.rows.length + " rows";
  $("impMap").innerHTML = F.map(function (f) {
    var opts = (f.multi ? "" : "<option value=''>— not in this file —</option>") + I.headers.map(function (h, i) { return "<option value='" + i + "'" + (I.map[f.k].indexOf(i) >= 0 ? " selected" : "") + ">" + esc(h) + "</option>"; }).join("");
    return "<label class='f'><span>" + f.n + (f.req ? " *" : "") + "</span><select data-k='" + f.k + "'" + (f.multi ? " multiple" : "") + ">" + opts + "</select>" + (f.multi ? "<span class='hint' style='text-transform:none;letter-spacing:0;font-family:var(--sans);font-weight:400;font-size:11.5px'>Ctrl/⌘-click to pick several; they are added up</span>" : "") + "</label>";
  }).join("");
  $("impMapCard").hidden = false; $("impGoMsg").textContent = "";
  preview();
}
$("impMap").addEventListener("change", function (e) {
  var s = e.target.closest("select"); if (!s) return;
  S.imp.map[s.dataset.k] = Array.prototype.filter.call(s.options, function (o) { return o.selected && o.value !== ""; }).map(function (o) { return Number(o.value); });
  preview();
});

/* value parsing */
function pNum(v) {
  if (v == null || v === "") return 0; if (typeof v === "number") return v; if (v instanceof Date) return 0;
  var s = String(v).trim(), neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/[₹\s]/g, "")) || /\bdr\b/i.test(s);
  s = s.replace(/[^0-9.]/g, ""); if (!s) return 0; var n = parseFloat(s); return isNaN(n) ? 0 : (neg ? -n : n);
}
var MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
function pDate(v) {
  if (v == null || v === "") return null;
  function iso(y, m, d) { if (y < 100) y += 2000; if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null; return y + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0"); }
  if (v instanceof Date) { var t = new Date(v.getTime() + 60000); return iso(t.getFullYear(), t.getMonth() + 1, t.getDate()); }
  if (typeof v === "number" && v > 20000 && v < 80000) { var x = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000); return iso(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate()); }
  var s = String(v).trim(), m;
  if ((m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/))) return iso(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})/))) { var a = +m[1], b = +m[2]; if (a <= 12 && b > 12) return iso(+m[3], a, b); return iso(+m[3], b, a); }
  if ((m = s.match(/^(\d{1,2})[-\s\/]([A-Za-z]{3,9})[-\s\/,]*(\d{2,4})/))) return MON[m[2].slice(0, 4).toLowerCase()] || MON[m[2].slice(0, 3).toLowerCase()] ? iso(+m[3], MON[m[2].slice(0, 4).toLowerCase()] || MON[m[2].slice(0, 3).toLowerCase()], +m[1]) : null;
  if ((m = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{2,4})/))) { var mm = MON[m[1].slice(0, 4).toLowerCase()] || MON[m[1].slice(0, 3).toLowerCase()]; return mm ? iso(+m[3], mm, +m[2]) : null; }
  return null;
}
function pId(v) { if (v == null || v === "") return ""; if (typeof v === "number") return String(Math.round(v)); return String(v).trim().replace(/^#/, "").replace(/\.0+$/, "").replace(/\s+/g, "").toLowerCase(); }
function pText(v) { if (v == null) return ""; if (v instanceof Date) return v.toISOString(); return String(v).trim(); }
function payMode(t) {
  t = String(t || "").toLowerCase();
  if (!t) return null;
  if (/zomato\s*pay|district|zomato\s*dining/.test(t)) return "zomato_pay";
  if (/eazy\s*diner/.test(t)) return "eazydiner";
  if (/dine\s*out|swiggy\s*dine/.test(t)) return "dineout";
  if (/^(zomato|swiggy)$|online|aggregator|zomato|swiggy/.test(t)) return "aggregator";
  if (/upi|g\s*pay|google\s*pay|phone\s*pe|paytm|bhim|\bqr\b|wallet/.test(t)) return "upi";
  if (/card|visa|master|amex|rupay|swipe|edc|pine\s*labs|debit/.test(t)) return "card";
  if (/cash/.test(t)) return "cash";
  if (/comp|complimentary|\bnc\b|non.?charg/.test(t)) return "comp";
  if (/credit|due|company|on\s*account|pending|tab/.test(t)) return "credit";
  return "other";
}
function cell(row, k) { var ix = S.imp.map[k] || []; return ix.length ? row[ix[0]] : ""; }
function sumCells(row, k) { var ix = S.imp.map[k] || []; var t = 0; ix.forEach(function (i) { t += pNum(row[i]); }); return t; }
function rawOf(row) { var o = {}; S.imp.headers.forEach(function (h, i) { if (i < 80 && row[i] !== "" && row[i] != null) o[h] = row[i] instanceof Date ? row[i].toISOString() : row[i]; }); return o; }

function normalize() {
  var I = S.imp, out = [], skipped = 0, byKey = {}, dup = 0;
  if (I.kind === "zomato" || I.kind === "swiggy") {
    I.rows.forEach(function (r) {
      var id = pId(cell(r, "order_id")); if (!id || !/\d/.test(id)) { skipped++; return; }
      var ov = Math.abs(pNum(cell(r, "order_value"))), com = Math.abs(sumCells(r, "commission")), ded = Math.abs(sumCells(r, "deductions"));
      var netIx = I.map.net_payout || [], net = netIx.length ? pNum(cell(r, "net_payout")) : ov - com - ded;
      var rec = { platform: I.kind, order_id: id, order_date: pDate(cell(r, "order_date")), order_value: ov, commission: com, deductions: ded, net_payout: net,
        payout_date: pDate(cell(r, "payout_date")), utr: pText(cell(r, "utr")) || null, status: pText(cell(r, "status")) || null, raw: rawOf(r) };
      var prev = byKey[id];
      if (prev) { dup++; ["order_value", "commission", "deductions", "net_payout"].forEach(function (k) { prev[k] += rec[k]; }); prev.order_date = prev.order_date || rec.order_date; prev.payout_date = prev.payout_date || rec.payout_date; prev.utr = prev.utr || rec.utr; }
      else { byKey[id] = rec; out.push(rec); }
    });
    out.forEach(function (r) { ["order_value", "commission", "deductions", "net_payout"].forEach(function (k) { r[k] = Math.round(r[k] * 100) / 100; }); });
    return { rows: out, skipped: skipped, dup: dup };
  }
  var src = I.kind === "petpooja" ? "petpooja" : "posist";
  I.rows.forEach(function (r) {
    var d = pDate(cell(r, "date")), bill = pText(cell(r, "bill_no")).replace(/\.0+$/, "");
    if (!d || !bill || /^(total|grand total|sub total)$/i.test(bill)) { skipped++; return; }
    var gross = pNum(cell(r, "gross")), disc = Math.abs(pNum(cell(r, "discount"))), tax = sumCells(r, "tax");
    var total = (I.map.total || []).length ? pNum(cell(r, "total")) : gross - disc + tax;
    if (!(I.map.gross || []).length) gross = total - tax + disc;
    var stTxt = (pText(cell(r, "status")) + " " + pText(cell(r, "order_type"))).toLowerCase();
    var status = /cancel|void|deleted|rejected/.test(stTxt) ? "cancelled" : /complimentary|\bcomp\b|\bnc\b|non.?charg/.test(stTxt) ? "complimentary" : "ok";
    if (/^(true|yes|1)$/i.test(pText(cell(r, "status"))) && /cancel/i.test(S.imp.headers[(I.map.status || [])[0]] || "")) status = "cancelled";
    var chTxt = (pText(cell(r, "channel")) + " " + pText(cell(r, "order_type"))).toLowerCase();
    var aggId = pId(cell(r, "agg_id"));
    var channel = /swiggy(?!\s*dine)/.test(chTxt) ? "swiggy" : /zomato(?!\s*pay)/.test(chTxt) && !/district|dining/.test(chTxt) ? "zomato" : "direct";
    if (channel === "direct" && aggId) { var all = JSON.stringify(rawOf(r)).toLowerCase(); channel = /swiggy(?!\s*dine)/.test(all) ? "swiggy" : /zomato(?!\s*pay)/.test(all) ? "zomato" : "other"; }
    if (channel === "direct") aggId = null;
    var ot = /deliver/.test(chTxt) || channel === "zomato" || channel === "swiggy" ? "delivery" : /take|pick|parcel/.test(chTxt) ? "takeaway" : "dine_in";
    var pay = {};
    if (status === "cancelled") pay = {};
    else if (status === "complimentary") pay = { comp: total };
    else if (channel === "zomato" || channel === "swiggy") pay = { aggregator: total };
    else {
      (I.map.pay_cols || []).forEach(function (i) { var a = pNum(r[i]); if (a) { var m = payMode(I.headers[i]) || "other"; pay[m] = (pay[m] || 0) + a; } });
      if (!Object.keys(pay).length) {
        var pm = pText(cell(r, "pay_mode")), parts = pm.split(/[,+\/&|]| and /i).map(function (x) { return payMode(x); }).filter(Boolean);
        var uniq = parts.filter(function (x, i) { return parts.indexOf(x) === i; });
        if (uniq.length === 1) pay[uniq[0]] = total; else if (total) pay.other = total;
      }
    }
    Object.keys(pay).forEach(function (k) { pay[k] = Math.round(pay[k] * 100) / 100; });
    var rec = { source: src, business_date: d, bill_no: bill, bill_time: pText(cell(r, "time")) || null, order_type: ot, channel: channel, aggregator_order_id: aggId || null,
      gross: Math.round(gross * 100) / 100, discount: Math.round(disc * 100) / 100, tax: Math.round(tax * 100) / 100, total: Math.round(total * 100) / 100, payments: pay, status: status, raw: rawOf(r) };
    var key = d + "|" + bill;
    if (byKey[key]) { dup++; var i0 = out.indexOf(byKey[key]); out[i0] = rec; byKey[key] = rec; } else { byKey[key] = rec; out.push(rec); }
  });
  return { rows: out, skipped: skipped, dup: dup };
}
function preview() {
  var I = S.imp, F = fieldsFor(I.kind), miss = F.filter(function (f) { return f.req && !(I.map[f.k] || []).length; });
  var n = normalize(); I.norm = n;
  var pay = I.kind === "zomato" || I.kind === "swiggy";
  var cols = pay ? [["order_id", "Order ID"], ["order_date", "Date"], ["order_value", "Value"], ["commission", "Commission"], ["deductions", "Deductions"], ["net_payout", "Net payout"], ["payout_date", "Payout"], ["utr", "UTR"]]
    : [["business_date", "Date"], ["bill_no", "Bill"], ["channel", "Source"], ["aggregator_order_id", "Platform order"], ["gross", "Gross"], ["discount", "Disc."], ["tax", "Tax"], ["total", "Total"], ["payments", "Paid by"], ["status", "Status"]];
  var money_ = { order_value: 1, commission: 1, deductions: 1, net_payout: 1, gross: 1, discount: 1, tax: 1, total: 1 };
  $("impPreview").innerHTML = "<thead><tr>" + cols.map(function (c) { return "<th" + (money_[c[0]] ? " class='r'" : "") + ">" + c[1] + "</th>"; }).join("") + "</tr></thead><tbody>" +
    n.rows.slice(0, 8).map(function (r) { return "<tr>" + cols.map(function (c) { var v = r[c[0]]; if (c[0] === "payments") v = Object.keys(v).map(function (k) { return label(k) + " " + money(v[k]); }).join(", ") || "—"; return "<td" + (money_[c[0]] ? " class='r num'" : "") + ">" + (money_[c[0]] ? money2(v) : esc(v == null || v === "" ? "—" : c[0].indexOf("date") >= 0 ? shortDate(v) : v)) + "</td>"; }).join("") + "</tr>"; }).join("") + "</tbody>";
  var dates = n.rows.map(function (r) { return r.business_date || r.order_date; }).filter(Boolean).sort();
  var t = { a: 0, b: 0, c: 0, d: 0 };
  n.rows.forEach(function (r) { if (pay) { t.a += r.order_value; t.b += r.commission + r.deductions; t.c += r.net_payout; t.d += r.order_value - r.commission - r.deductions; } else if (r.status === "ok") { t.a += r.total; if (r.channel !== "direct") t.b += r.total; t.c += r.tax; } else if (r.status === "cancelled") t.d++; });
  var warn = [];
  if (miss.length) warn.push("Choose a column for: " + miss.map(function (f) { return f.n; }).join(", ") + ".");
  if (!pay && n.dup > n.rows.length * 0.2 && n.dup > 5) warn.push("Many rows repeat the same bill number (" + n.dup + "). This looks like an item-wise report: export the <b>bill-wise</b> sales report from Posist instead.");
  if (pay && Math.abs(t.d - t.c) > Math.max(5, t.c * 0.01) && (I.map.net_payout || []).length) warn.push("Order value − commission − deductions = " + money(t.d) + ", but the net payout column adds up to " + money(t.c) + ". Check the commission and deduction columns before importing.");
  if (n.skipped) warn.push(n.skipped + " rows without a " + (pay ? "valid order ID" : "date or bill number") + " will be skipped (usually totals or blank lines).");
  $("impTotals").innerHTML = pay
    ? stat("Orders", n.rows.length, dates.length ? niceDate(dates[0]) + " – " + niceDate(dates[dates.length - 1]) : "no dates") + stat("Order value", money(t.a)) + stat("Commission + deductions", money(t.b), t.a ? (t.b / t.a * 100).toFixed(1) + "% of order value" : "") + stat("Net payout", money(t.c))
    : stat("Bills", n.rows.length, dates.length ? niceDate(dates[0]) + " – " + niceDate(dates[dates.length - 1]) : "no dates") + stat("Sales (settled bills)", money(t.a)) + stat("Of which Zomato / Swiggy", money(t.b)) + stat("Cancelled bills", t.d);
  $("impGoMsg").className = "msg " + (miss.length ? "err" : ""); $("impGoMsg").innerHTML = warn.join("<br>");
  $("impGo").disabled = !!miss.length || !n.rows.length || (!pay && n.dup > n.rows.length * 0.2 && n.dup > 5);
}
$("impGo").addEventListener("click", function () {
  var I = S.imp; if (!I || !I.norm) return;
  var saved = {}; Object.keys(I.map).forEach(function (k) { saved[k] = I.map[k].map(function (i) { return I.headers[i]; }); });
  try { localStorage.setItem("rl-ops-map-" + I.kind, JSON.stringify(saved)); } catch (e) {}
  var pay = I.kind === "zomato" || I.kind === "swiggy", rows = I.norm.rows;
  var dates = rows.map(function (r) { return r.business_date || r.order_date; }).filter(Boolean).sort();
  var btn = $("impGo"); btn.disabled = true; $("impGoMsg").className = "msg"; $("impGoMsg").textContent = "Importing 0 of " + rows.length + "…";
  sb.from("ops_imports").insert({ kind: pay ? "payout" : "pos", source: I.kind, file_name: I.file, rows_total: rows.length, period_from: dates[0] || null, period_to: dates[dates.length - 1] || null }).select().single().then(function (r) {
    if (r.error) throw r.error;
    var impId = r.data.id, done = 0, size = 400;
    rows.forEach(function (x) { x.import_id = impId; });
    function chunk(i) {
      if (i >= rows.length) return Promise.resolve();
      return sb.from(pay ? "ops_payouts" : "ops_pos_bills").upsert(rows.slice(i, i + size), { onConflict: pay ? "platform,order_id" : "source,business_date,bill_no" }).then(function (u) {
        if (u.error) throw u.error; done = Math.min(rows.length, i + size); $("impGoMsg").textContent = "Importing " + done + " of " + rows.length + "…"; return chunk(i + size);
      });
    }
    return chunk(0);
  }).then(function () {
    toast(rows.length + (pay ? " orders" : " bills") + " imported");
    $("impMapCard").hidden = true; S.imp = null; btn.disabled = false; $("impKind").value = "auto";
    impMsg("Imported " + rows.length + (pay ? " " + I.kind + " orders" : " bills") + (dates.length ? " for " + niceDate(dates[0]) + " – " + niceDate(dates[dates.length - 1]) : "") + ". " + (pay ? "<a href='#agg'>See the reconciliation</a>." : "<a href='#close'>Go to the daily close</a> or <a href='#agg'>Zomato &amp; Swiggy</a>."), "okm");
    if (!pay && dates.length) S.closeDate = dates[dates.length - 1];
    if (dates.length) { $("aggFrom").value = dates[0] < $("aggFrom").value ? dates[0] : $("aggFrom").value; }
    loadImports();
  }).catch(function (e) { btn.disabled = false; $("impGoMsg").className = "msg err"; $("impGoMsg").textContent = errText(e); });
});
function loadImports() {
  sb.from("ops_imports").select("*").order("imported_at", { ascending: false }).limit(30).then(function (r) {
    if (r.error) { $("impHist").innerHTML = "<tr><td colspan='6' class='empty'>" + esc(errText(r.error)) + "</td></tr>"; return; }
    $("impHist").innerHTML = (r.data || []).map(function (x) {
      return "<tr><td>" + stamp(x.imported_at) + "</td><td>" + ({ posist: "Posist bills", petpooja: "Petpooja bills", zomato: "Zomato payouts", swiggy: "Swiggy payouts" }[x.source] || x.source) + "</td><td>" + esc(x.file_name || "") + "</td><td class='r num'>" + x.rows_total + "</td><td>" + (x.period_from ? shortDate(x.period_from) + (x.period_to && x.period_to !== x.period_from ? " – " + shortDate(x.period_to) : "") : "—") + "</td><td>" + esc(x.imported_by_name || "") + "</td></tr>";
    }).join("") || "<tr><td colspan='6' class='empty'>Nothing imported yet.</td></tr>";
  });
}

/* ------------------------------------------------------------ start */
sb.auth.getSession().then(function (r) { boot(r.data && r.data.session); });
sb.auth.onAuthStateChange(function (ev, session) { if (ev === "SIGNED_OUT") showSignedOut(); if (ev === "TOKEN_REFRESHED" && !S.me) boot(session); });
})();
