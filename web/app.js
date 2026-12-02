(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  function uid() {
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16),
      hex.slice(16, 20), hex.slice(20)].join("-");
  }
  const now = () => new Date().toISOString();
  const esc = (value = "") => String(value).replace(/[&<>'"]/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;"
  })[char]);
  const projectEmojis = [
    "📌", "🚀", "💻", "🛠️", "🎯", "📋", "✅", "🐛", "✨", "🔥",
    "⚡️", "🌱", "📦", "🧪", "🎨", "📱", "🌐", "🔒", "💡", "📊",
    "🏗️", "🧭", "🏠", "💼", "🤖", "📝", "🔧", "📣", "🛒", "❤️"
  ];
  const noteColors = [
    { name: "Yellow", value: "#fff3a3" },
    { name: "Blue", value: "#cde8ff" },
    { name: "Green", value: "#d8f3dc" },
    { name: "Pink", value: "#ffd6e7" },
    { name: "Purple", value: "#e8d8ff" },
    { name: "Gray", value: "#e7e9ed" }
  ];

  function createProject(name = "My Project", includeExamples = false, emoji = "", color = "#3b82f6") {
    const columns = [
      { id: uid(), name: "To Do", color: "#64748b" },
      { id: uid(), name: "In Progress", color: "#3b82f6" },
      { id: uid(), name: "Review", color: "#8b5cf6" },
      { id: uid(), name: "Blocked", color: "#ef4444" },
      { id: uid(), name: "Done", color: "#22c55e" }
    ];
    const labels = [
      { id: uid(), name: "Feature", color: "#2563eb" },
      { id: uid(), name: "Bug", color: "#dc2626" },
      { id: uid(), name: "Improvement", color: "#7c3aed" }
    ];
    const sprint = {
      id: uid(), name: "Sprint 1", goal: "Ship the first useful version",
      startDate: dateInput(new Date()), endDate: dateInput(new Date(Date.now() + 14 * 86400000)), active: true
    };
    return {
      id: uid(),
      name,
      emoji,
      color,
      nextTicketNumber: includeExamples ? 3 : 1,
      columns,
      labels,
      notes: [],
      sprints: includeExamples ? [sprint] : [],
      tickets: includeExamples ? [
        {
          id: uid(), number: 1, title: "Welcome to Cardloft",
          description: "Open this ticket to add notes, comments, labels and sprint details.", notes: "",
          columnId: columns[0].id, sprintId: sprint.id, labelIds: [labels[0].id], priority: "medium",
          comments: [], createdAt: now(), updatedAt: now()
        },
        {
          id: uid(), number: 2, title: "Drag me to another column",
          description: "Cards can be moved between any of your custom workflow columns.", notes: "",
          columnId: columns[1].id, sprintId: sprint.id, labelIds: [labels[2].id], priority: "high",
          comments: [], createdAt: now(), updatedAt: now()
        }
      ] : []
    };
  }

  function starterWorkspace() {
    return createProject("My Project", true);
  }

  function normalizeProject(project) {
    project.id ||= uid();
    project.name ||= "Untitled Project";
    project.emoji ||= "";
    project.color ||= "#3b82f6";
    project.labels ||= [];
    project.notes ||= [];
    project.sprints ||= [];
    project.tickets ||= [];
    if (!Array.isArray(project.columns) || project.columns.length === 0) {
      project.columns = createProject().columns;
    }
    project.nextTicketNumber ||= Math.max(0, ...project.tickets.map(t => t.number || 0)) + 1;
    project.tickets.forEach(ticket => {
      ticket.comments ||= [];
      ticket.labelIds ||= [];
      ticket.notes ||= "";
      ticket.description ||= "";
      ticket.priority ||= "medium";
    });
    project.notes.forEach(note => {
      note.id ||= uid();
      note.title ||= "Untitled note";
      note.body ||= "";
      note.color ||= noteColors[0].value;
      note.createdAt ||= now();
      note.updatedAt ||= note.createdAt;
    });
    return project;
  }

  function normalize(candidate) {
    let portfolio;
    if (candidate && Array.isArray(candidate.projects)) {
      portfolio = candidate;
      portfolio.projects = portfolio.projects.map(normalizeProject);
    } else if (candidate && Array.isArray(candidate.columns)) {
      const migratedProject = normalizeProject(candidate);
      portfolio = { version: 2, activeProjectId: migratedProject.id, projects: [migratedProject] };
    } else {
      const initialProject = starterWorkspace();
      portfolio = { version: 2, activeProjectId: initialProject.id, projects: [initialProject] };
    }

    if (portfolio.projects.length === 0) portfolio.projects.push(createProject());
    if (!portfolio.projects.some(project => project.id === portfolio.activeProjectId)) {
      portfolio.activeProjectId = portfolio.projects[0].id;
    }
    portfolio.version = 2;
    return portfolio;
  }

  const team = $('meta[name="cardloft-mode"][content="team"]') ? {
    localAuth: Boolean($('meta[name="cardloft-auth"][content="local"]')),
    sso: Boolean($('meta[name="cardloft-sso"][content="enabled"]')), me: null, members: [], revision: 0, saving: false, refreshing: false, dirty: false,
    status: "saved", message: "All changes saved", filter: "all"
  } : null;
  let portfolio = team ? null : normalize(selectStoredCandidate(readFallback(), window.__CARDLOFT_DATA__));
  let state = portfolio?.projects.find(project => project.id === portfolio.activeProjectId);
  const ui = { screen: "kanban", selectedSprintId: state ? defaultSprintId() : null, settingsTab: "project" };
  let toastTimer;
  let pointerDrag = null;
  let suppressCardClickUntil = 0;
  let teamPoller;

  async function teamRequest(path = "/api/team", method = "GET", body) {
    const headers = method === "GET" ? {} : {
      "Content-Type": "application/json",
      "X-Cardloft-Request": "1",
      ...(team.me ? { "X-Cardloft-Editing-User": team.me.id } : {})
    };
    const response = await fetch(path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store", redirect: "error"
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const error = new Error(data.error || "Shared workspace is unavailable.");
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  function applyTeamSnapshot(data) {
    if (team.me && team.me.id !== data.me.id) {
      throw new Error("Your sign-in changed. Refresh this tab to use the new account.");
    }
    const previousProject = state?.id;
    team.me = data.me;
    team.members = data.members;
    team.revision = data.revision;
    portfolio = normalize(data.workspace);
    state = portfolio.projects.find(project => project.id === previousProject) || portfolio.projects[0];
    if (!state.sprints.some(sprint => sprint.id === ui.selectedSprintId)) ui.selectedSprintId = defaultSprintId();
    render();
  }

  async function startTeam() {
    $("#app").innerHTML = '<div class="empty" role="status"><p>Loading shared workspace…</p></div>';
    try {
      applyTeamSnapshot(await teamRequest());
      watchTeam();
    } catch (error) {
      if (team.localAuth && error.status === 401) {
        const failed = new URLSearchParams(window.location.search).get("sso") === "failed";
        if (failed) window.history.replaceState(null, "", "/");
        return showLogin(false, failed ? "SSO sign-in failed. Check that your Cardloft account is mapped and your SSO account has access." : "");
      }
      $("#app").innerHTML = `<div class="empty"><div><h2>Unable to open workspace</h2>
        <p>${esc(error.message)}</p><button class="button" data-action="team-start">Try again</button></div></div>`;
    }
  }

  function watchTeam() {
    window.clearInterval(teamPoller);
    teamPoller = window.setInterval(refreshTeam, 8000);
  }

  function showLogin(activate = false, message = "") {
    $("#app").innerHTML = `<main class="team-login">
      <form class="modal" id="team-login-form" data-activate="${activate}">
        <div class="modal-head"><div><h1 style="margin:0;font-size:20px">Cardloft</h1>
          <p>${activate ? "Activate your team account" : "Sign in to your team workspace"}</p></div></div>
        <div class="modal-body">
          <div class="field"><label for="login-username">Username</label>
            <input id="login-username" name="username" autocomplete="username" maxlength="80" required></div>
          ${activate ? `<div class="field"><label for="login-code">Setup code</label>
            <input id="login-code" name="code" autocomplete="one-time-code" autocapitalize="off" spellcheck="false" required></div>` : ""}
          <div class="field"><label for="login-password">Password</label>
            <input id="login-password" name="password" type="password" autocomplete="${activate ? "new-password" : "current-password"}"
              ${activate ? 'minlength="12"' : ""} maxlength="128" required></div>
          <p class="team-auth-message" role="status">${esc(message)}</p>
          ${team.sso && !activate ? '<div class="team-sso"><a class="button" href="/api/auth/sso">Sign in with SSO</a></div>' : ""}
        </div>
        <div class="modal-foot">
          <button class="button" type="button" data-action="${activate ? "team-show-login" : "team-show-activate"}">${activate ? "Back to sign in" : "Use a setup code"}</button>
          <span class="spacer"></span>
          <button class="button primary" type="submit">${activate ? "Activate account" : "Sign in"}</button>
        </div>
      </form>
    </main>`;
    $("#login-username").focus();
  }

  async function signInTeam(form, data) {
    const activate = form.dataset.activate === "true";
    const button = $('button[type="submit"]', form);
    const status = $(".team-auth-message", form);
    button.disabled = true;
    status.textContent = activate ? "Activating account…" : "Signing in…";
    try {
      const body = { username: data.get("username").trim(), password: data.get("password") };
      if (activate) body.code = data.get("code").trim();
      const result = await teamRequest(activate ? "/api/auth/activate" : "/api/auth/login", "POST", body);
      applyTeamSnapshot(result);
      watchTeam();
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  }

  function endTeamSession(message) {
    window.clearInterval(teamPoller);
    team.me = null;
    team.members = [];
    team.status = "saved";
    team.message = "All changes saved";
    team.filter = "all";
    portfolio = null;
    state = null;
    ui.screen = "kanban";
    ui.selectedSprintId = null;
    closeModal();
    showLogin(false, message);
  }

  async function signOutTeam() {
    if (team.dirty || team.saving) return toast("Save or download your changes before signing out.");
    try {
      await teamRequest("/api/auth/logout", "POST", {});
      endTeamSession("You have signed out.");
    } catch (error) {
      toast(error.message);
    }
  }

  function showPasswordForm() {
    showModal(`<form class="modal" id="team-password-form" aria-labelledby="team-password-title">
      <div class="modal-head"><h2 id="team-password-title">Change password</h2></div>
      <div class="modal-body">
        <div class="field"><label for="team-current-password">Current password</label>
          <input id="team-current-password" type="password" name="current" autocomplete="current-password" maxlength="128" required></div>
        <div class="field"><label for="team-new-password">New password</label>
          <input id="team-new-password" type="password" name="password" autocomplete="new-password" minlength="12" maxlength="128" required></div>
        <p class="team-auth-message" role="status"></p>
      </div>
      <div class="modal-foot"><button type="button" class="button" data-action="team">Back</button><span class="spacer"></span>
        <button type="submit" class="button primary">Change password</button></div>
    </form>`);
  }

  async function changeTeamPassword(form, data) {
    const button = $('button[type="submit"]', form);
    const status = $(".team-auth-message", form);
    button.disabled = true;
    status.textContent = "Changing password…";
    try {
      await teamRequest("/api/auth/password", "POST", { current: data.get("current"), password: data.get("password") });
      if ($("#team-password-form")) showTeam();
      toast("Password changed. Other sessions were signed out.");
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  }

  async function refreshTeam() {
    if (team.refreshing || team.dirty || team.saving || pointerDrag || $(".modal-backdrop") || document.hidden) return;
    team.refreshing = true;
    try {
      const data = await teamRequest();
      if (data.revision < team.revision || team.dirty || team.saving || pointerDrag || $(".modal-backdrop")) return;
      const changed = team.revision !== data.revision || JSON.stringify(team.members) !== JSON.stringify(data.members)
        || JSON.stringify(team.me) !== JSON.stringify(data.me);
      if (changed) applyTeamSnapshot(data);
      if (team.status !== "saved") setTeamStatus("saved", "All changes saved");
    } catch (error) {
      if (team.localAuth && error.status === 401) endTeamSession("Your session ended. Sign in again.");
      else setTeamStatus("error", error.message);
    } finally {
      team.refreshing = false;
    }
  }

  function setTeamStatus(status, message) {
    team.status = status;
    team.message = message;
    const element = $("#team-sync");
    if (element) element.innerHTML = teamStatusHTML();
  }

  function teamStatusHTML() {
    const blocked = ["error", "conflict"].includes(team.status) && team.dirty;
    return `<span role="status">${esc(team.message)}</span>${blocked ? `
      <div class="team-sync-actions">
        ${team.status === "error" ? '<button class="button" data-action="team-retry">Retry save</button>' : ""}
        <button class="button" data-action="team-download">Download draft</button>
        <button class="button" data-action="team-reload">Load shared workspace</button>
      </div>` : ""}`;
  }

  async function saveTeam() {
    if (!team.dirty || team.saving || team.status === "conflict") return;
    team.saving = true;
    team.dirty = false;
    setTeamStatus("saving", "Saving shared workspace…");
    try {
      const data = await teamRequest("/api/team/workspace", "PUT", {
        revision: team.revision, workspace: portfolio
      });
      team.revision = data.revision;
      setTeamStatus("saved", "All changes saved");
    } catch (error) {
      team.dirty = true;
      setTeamStatus(error.status === 409 ? "conflict" : "error", error.status === 409
        ? "Someone changed the shared workspace. Download your draft before loading their changes."
        : `${error.message} Your changes are saved only in this tab.`);
    } finally {
      team.saving = false;
    }
    if (team.status === "saved" && team.dirty) saveTeam();
  }

  async function reloadTeam() {
    if (!confirm("Load the latest workspace and discard the unsaved changes in this tab?")) return;
    try {
      const data = await teamRequest();
      applyTeamSnapshot(data);
      closeModal();
      team.dirty = false;
      setTeamStatus("saved", "All changes saved");
    } catch (error) {
      toast(error.message);
    }
  }

  function downloadTeamDraft() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(portfolio, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "cardloft-workspace.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function importProjects(candidate, copyExisting = false) {
    if (!candidate || (!Array.isArray(candidate.projects) && !Array.isArray(candidate.columns))) return;
    const existingIds = new Set(portfolio.projects.map(project => project.id));
    const activeMembers = new Set(team.members.filter(member => member.active).map(member => member.id));
    const projects = normalize(candidate).projects.filter(project => copyExisting || !existingIds.has(project.id)).map(project => {
      if (existingIds.has(project.id)) {
        project.id = uid();
        project.name = `${project.name.slice(0, 485)} (imported)`;
      }
      for (const ticket of project.tickets) {
        if (!activeMembers.has(ticket.assigneeId)) ticket.assigneeId = null;
      }
      return project;
    });
    if (!projects.length) return toast("These projects are already in the shared workspace.");
    if (!confirm("Copy these local projects to the shared workspace? All team members can read their tickets, comments and notes.")) return;
    portfolio.projects.push(...projects);
    save("Projects imported");
    closeModal();
    render();
  }

  async function importDraft(file) {
    if (!file) return;
    try {
      importProjects(JSON.parse(await file.text()), true);
    } catch {
      toast("Unable to read the Cardloft draft.");
    }
  }

  function selectAssignee(selected = null) {
    const members = team.members.filter(member => member.active || member.id === selected);
    return `<div class="field"><label for="ticket-assignee">Assign to</label><select id="ticket-assignee" name="assigneeId">
      <option value="">Unassigned</option>
      ${members.map(member => `<option value="${esc(member.id)}" ${member.id === selected ? "selected" : ""}>${esc(member.username)}${member.active ? "" : " (suspended)"}</option>`).join("")}
    </select></div>`;
  }

  function showTeam(setup = null) {
    const rows = [...team.members].sort((a, b) => a.username.localeCompare(b.username)).map(member => `
      <li class="team-member"><div><strong>${esc(member.username)}</strong>
        <small>${!member.active ? "Suspended" : member.pending ? "Awaiting setup" : member.admin ? "Administrator" : "Member"}</small></div>
        ${team.me.admin && (!member.admin || team.sso) ? `<div class="team-member-actions">
          ${team.sso ? `<button class="button" data-action="team-map" data-member-id="${esc(member.id)}"
            aria-label="SSO mapping for ${esc(member.username)}">SSO mapping</button>` : ""}
          ${team.localAuth && member.active && !member.admin ? `<button class="button" data-action="team-reset" data-member-id="${esc(member.id)}"
            aria-label="New setup code for ${esc(member.username)}">New setup code</button>` : ""}
          ${!member.admin ? `<button class="button" data-action="team-member" data-member-id="${esc(member.id)}"
            aria-label="${member.active ? "Suspend" : "Restore"} ${esc(member.username)}">${member.active ? "Suspend" : "Restore"}</button>` : ""}
        </div>` : ""}
      </li>`).join("");
    showModal(`
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="team-title">
        <div class="modal-head"><div><h2 id="team-title">Team members</h2><p>Signed in as ${esc(team.me.username)}</p></div></div>
        <div class="modal-body">
          <p class="created">${team.localAuth ? "Share setup codes privately. They expire after 24 hours and can be used once." : "Members appear after their first sign-in."}</p>
          ${team.localAuth && team.me.admin ? `<form id="team-member-form" class="team-member-form">
            <label for="team-new-username">Username</label>
            <input id="team-new-username" name="username" maxlength="80" required>
            ${team.sso ? ssoFields() : ""}
            <button class="button primary" type="submit">Create member</button>
          </form>` : ""}
          ${setup ? `<div class="field team-setup-code"><label for="team-setup-code">Password setup code for ${esc(setup.username)}</label>
            <input id="team-setup-code" value="${esc(setup.code)}" readonly>
            <p class="created" role="status">Copy this code before closing the panel. It is shown only once.</p>
          </div>` : ""}
          <ul class="team-members">${rows}</ul>
          ${team.me.admin ? '<button class="button" data-action="team-download">Export workspace</button>' : ""}
          ${readFallback() ? '<button class="button" data-action="team-import">Import projects from this browser</button>' : ""}
          <div class="field team-import"><label for="team-draft-file">Import a Cardloft draft</label>
            <input id="team-draft-file" type="file" accept=".json,application/json">
          </div>
        </div>
        <div class="modal-foot">${team.localAuth ? '<button class="button" data-action="team-password">Change password</button><button class="button" data-action="team-logout">Sign out</button>' : ""}<span class="spacer"></span><button class="button" data-close-modal>Done</button></div>
      </div>`);
    if (setup) $("#team-setup-code")?.select();
    else $(".modal [data-close-modal]")?.focus();
  }

  function ssoFields(member = {}) {
    return `<div class="team-sso-fields">
      <div class="field"><label for="team-sso-email">SSO email</label>
        <input id="team-sso-email" name="email" type="email" value="${esc(member.email)}" maxlength="254"></div>
      <div class="field"><label for="team-sso-username">Expected SSO username (optional)</label>
        <input id="team-sso-username" name="ssoUsername" value="${esc(member.expectedSsoUsername)}" maxlength="150"></div>
    </div>`;
  }

  function showSsoMapping(id) {
    const member = team.members.find(entry => entry.id === id);
    if (!member) return;
    showModal(`<form class="modal" id="team-sso-map" data-member-id="${esc(id)}" aria-labelledby="team-sso-title">
      <div class="modal-head"><div><h2 id="team-sso-title">SSO mapping</h2><p>${esc(member.username)}</p></div></div>
      <div class="modal-body">
        ${ssoFields(member)}
        <p class="created">${member.ssoLinked ? `Linked SSO username: ${esc(member.ssoUsername)}` : "The account will link after a verified SSO sign-in."}</p>
        <p class="created">Clear both fields to remove SSO access for this account.</p>
        <p class="team-auth-message" role="status"></p>
      </div>
      <div class="modal-foot"><button class="button" type="button" data-action="team">Back</button><span class="spacer"></span>
        <button class="button primary" type="submit">Save mapping</button></div>
    </form>`);
  }

  async function saveSsoMapping(form, data) {
    const button = $('button[type="submit"]', form);
    const status = $(".team-auth-message", form);
    button.disabled = true;
    status.textContent = "Saving mapping…";
    try {
      const result = await teamRequest(`/api/team/members/${encodeURIComponent(form.dataset.memberId)}/sso`, "PATCH", {
        email: data.get("email"), ssoUsername: data.get("ssoUsername")
      });
      team.members = result.members;
      team.me = result.me;
      render();
      if ($("#team-sso-map")) showTeam();
      toast("SSO mapping saved");
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  }

  async function issueSetupCode(button, path, body) {
    button.disabled = true;
    try {
      const data = await teamRequest(path, "POST", body);
      team.members = data.members;
      if ($("#team-title")) showTeam(data.setup);
    } catch (error) {
      button.disabled = false;
      toast(error.message);
    }
  }

  function resetTeamMember(button) {
    const member = team.members.find(item => item.id === button.dataset.memberId);
    if (!member || !confirm(`Issue a new setup code for ${member.username}? This ends their existing sessions and resets their password.`)) return;
    return issueSetupCode(button, `/api/team/members/${encodeURIComponent(member.id)}/setup-code`, {});
  }

  async function changeMembership(button) {
    const member = team.members.find(item => item.id === button.dataset.memberId);
    if (!member || !confirm(`${member.active ? "Suspend" : "Restore"} Cardloft access for ${member.username}?`)) return;
    button.disabled = true;
    try {
      const data = await teamRequest(`/api/team/members/${encodeURIComponent(member.id)}`, "PATCH", { active: !member.active });
      team.members = data.members;
      showTeam();
      toast(member.active ? "Access suspended" : "Access restored");
    } catch (error) {
      button.disabled = false;
      toast(error.message);
    }
  }

  function readFallback() {
    try { return JSON.parse(localStorage.getItem("cardloft-workspace")); } catch (_) { return null; }
  }

  function selectStoredCandidate(localCopy, nativeCopy) {
    if (!localCopy) return nativeCopy;
    if (!nativeCopy) return localCopy;
    const localRevision = Date.parse(localCopy.updatedAt || "");
    const nativeRevision = Date.parse(nativeCopy.updatedAt || "");
    if (Number.isFinite(localRevision) && Number.isFinite(nativeRevision)) {
      return localRevision >= nativeRevision ? localCopy : nativeCopy;
    }
    if (Number.isFinite(localRevision)) return localCopy;
    if (Number.isFinite(nativeRevision)) return nativeCopy;
    return nativeCopy;
  }

  function save(message) {
    if (team) {
      team.dirty = true;
      if (!["error", "conflict"].includes(team.status)) saveTeam();
      else setTeamStatus(team.status, team.message);
      return;
    }
    portfolio.activeProjectId = state.id;
    portfolio.updatedAt = now();
    const json = JSON.stringify(portfolio);
    try { localStorage.setItem("cardloft-workspace", json); } catch (_) {}
    try {
      if (window.webkit?.messageHandlers?.storage) window.webkit.messageHandlers.storage.postMessage(json);
      else if (window.chrome?.webview) window.chrome.webview.postMessage(json);
    } catch (_) {}
    if (message) toast(message);
  }

  function defaultSprintId() {
    return state.sprints.find(sprint => sprint.active)?.id || state.sprints[0]?.id || null;
  }

  function activateProject(projectId) {
    const project = portfolio.projects.find(item => item.id === projectId);
    if (!project) return;
    state = project;
    portfolio.activeProjectId = project.id;
    ui.selectedSprintId = defaultSprintId();
    if (!team) save();
    render();
  }

  function toast(message) {
    const element = $("#toast");
    element.textContent = message;
    element.classList.add("toast");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => element.classList.remove("toast"), 1700);
  }

  const icons = {
    team: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2m1-14a3 3 0 0 1 0 6m2 2a4 4 0 0 1 3 4v2"/></svg>',
    kanban: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="5" height="10" rx="1"/><rect x="17" y="4" width="4" height="13" rx="1"/></svg>',
    sprint: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M13 3 8 12h5l-2 9 6-11h-5l1-7Z"/></svg>',
    backlog: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16v13H4zM7 4h10v3M8 11h8M8 15h6"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 5v6.5L12.5 20 20 12.5 11.5 4H5a1 1 0 0 0-1 1Z"/><circle cx="8" cy="8" r="1.4"/></svg>',
    note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 3h14v13l-5 5H5V3Z"/><path d="M14 21v-5h5M8 8h8M8 12h6"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h9M17 7h3M4 17h3M11 17h9M13 4v6M7 14v6"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"/></svg>',
    pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m4 16-.8 4.8L8 20l11-11-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg>',
    up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 14 6-6 6 6"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 10 6 6 6-6"/></svg>'
  };

  function dateInput(date) {
    const offset = date.getTimezoneOffset();
    return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 10);
  }

  function formatDate(value, withTime = false) {
    if (!value) return "";
    const date = new Date(value.length === 10 ? `${value}T12:00:00` : value);
    return new Intl.DateTimeFormat(undefined, withTime
      ? { dateStyle: "medium", timeStyle: "short" }
      : { dateStyle: "medium" }).format(date);
  }

  function labelsFor(ticket) {
    return state.labels.filter(label => ticket.labelIds.includes(label.id));
  }

  function visibleTickets() {
    let tickets = state.tickets;
    if (ui.screen === "backlog") tickets = tickets.filter(ticket => !ticket.sprintId);
    if (ui.screen === "sprint") tickets = tickets.filter(ticket => ticket.sprintId === ui.selectedSprintId);
    if (team?.filter === "mine") return tickets.filter(ticket => ticket.assigneeId === team.me.id);
    if (team?.filter === "unassigned") return tickets.filter(ticket => !ticket.assigneeId);
    return tickets;
  }

  function render() {
    const isNotes = ui.screen === "notes";
    const tickets = isNotes ? [] : visibleTickets();
    const itemCount = isNotes ? state.notes.length : tickets.length;
    const selectedSprint = state.sprints.find(s => s.id === ui.selectedSprintId);
    const titles = {
      kanban: ["Kanban board", "All tickets across your workflow"],
      sprint: ["Sprint board", selectedSprint?.goal || "Focus on the work selected for this sprint"],
      backlog: ["Backlog", "Tickets that are not assigned to a sprint"],
      notes: ["Notes", `${team ? "Shared" : "Private"} project notebook for ${projectDisplayName(state)}`]
    };
    const [title, subtitle] = titles[ui.screen];

    $("#app").innerHTML = `
      <div class="shell${team ? " team-shell" : ""}">
        <aside class="sidebar">
          <div class="sidebar-brand">
            <strong>Cardloft</strong>
            <span>${team ? "Team workspace" : "Offline workspace"}</span>
          </div>
          <div class="projects-heading"><span>Projects</span><button data-action="new-project" title="Create project">${icons.plus}</button></div>
          <div class="project-list">${projectListHTML()}</div>
          <div class="sidebar-footer">
            ${team ? `<div class="team-identity"><strong>${esc(team.me.username)}</strong>
              ${team.me.email ? `<small>${esc(team.me.email)}</small>` : ""}</div>
              <button data-action="team">${icons.team}<span>Team members</span></button>` : ""}
            <button data-action="settings">${icons.settings}<span>${team ? "Project settings" : "Manage selected project"}</span></button>
            ${team?.localAuth ? '<button class="team-logout" data-action="team-logout">Sign out</button>' : ""}
          </div>
        </aside>
        <main class="content">
          <header class="topbar">
            <div class="heading"><div class="heading-row"><h1>${esc(title)}</h1><span class="count">${itemCount}</span></div><p>${esc(subtitle)}</p></div>
            <nav class="board-switcher" aria-label="Board view">
              ${boardNavButton("kanban", "Kanban", icons.kanban)}
              ${boardNavButton("sprint", "Sprint", icons.sprint)}
              ${boardNavButton("backlog", "Backlog", icons.backlog)}
              ${boardNavButton("notes", "Notes", icons.note)}
              <button data-action="settings-labels">${icons.tag}<span>Labels</span></button>
            </nav>
            <div class="top-actions">
              ${ui.screen === "sprint" && state.sprints.length ? sprintPicker() : ""}
              <button class="icon-button" data-action="settings" title="Manage workspace">${icons.settings}</button>
              ${isNotes
                ? `<button class="button primary" data-action="new-note">${icons.plus}New note</button>`
                : `<button class="button primary" data-action="new-ticket" ${ui.screen === "sprint" && !ui.selectedSprintId ? "disabled" : ""}>${icons.plus}New ticket</button>`}
            </div>
          </header>
          ${team ? `<div class="team-toolbar">
            ${isNotes ? "" : `<label>Assignee <select id="team-assignee-filter">
              <option value="all" ${team.filter === "all" ? "selected" : ""}>All tickets</option>
              <option value="mine" ${team.filter === "mine" ? "selected" : ""}>Assigned to me</option>
              <option value="unassigned" ${team.filter === "unassigned" ? "selected" : ""}>Unassigned</option>
            </select></label>`}
            <div id="team-sync">${teamStatusHTML()}</div>
          </div>` : ""}
          ${isNotes ? notesView() : (ui.screen === "sprint" && !state.sprints.length ? emptySprint() : board(tickets))}
        </main>
      </div>`;
  }

  function boardNavButton(screen, label, icon) {
    return `<button class="${ui.screen === screen ? "active" : ""}" data-screen="${screen}">${icon}<span>${label}</span></button>`;
  }

  function projectListHTML() {
    return portfolio.projects.map(project => `
      <div class="project-row ${project.id === state.id ? "active" : ""}" style="--project-color:${project.color}">
        <button class="project-select" data-project-id="${project.id}">
          <span class="project-dot"></span>
          <span class="project-copy">
            <strong style="color:${project.color}">${esc(projectDisplayName(project))}</strong>
            <small>${project.tickets.length} ticket${project.tickets.length === 1 ? "" : "s"}</small>
          </span>
        </button>
        <button class="project-edit" data-action="edit-project" data-project-id="${project.id}" title="Edit ${esc(project.name)}">${icons.pencil}</button>
      </div>`).join("");
  }

  function projectDisplayName(project) {
    const emoji = (project.emoji || "").trim();
    return `${emoji ? `${emoji} ` : ""}${project.name}`;
  }

  function sprintPicker() {
    return `<select class="sprint-picker" id="sprint-picker" aria-label="Sprint">
      ${state.sprints.map(sprint => `<option value="${sprint.id}" ${sprint.id === ui.selectedSprintId ? "selected" : ""}>${esc(sprint.name)}${sprint.active ? "" : " (completed)"}</option>`).join("")}
    </select>`;
  }

  function emptySprint() {
    return `<div class="empty"><div>${icons.sprint}<h2>No sprint yet</h2><p>Create a sprint to plan a focused set of tickets.</p><button class="button" data-action="settings-sprints">Manage sprints</button></div></div>`;
  }

  function board(tickets) {
    return `<div class="board-wrap"><div class="board">
      ${state.columns.map(column => columnHTML(column, tickets.filter(ticket => ticket.columnId === column.id))).join("")}
    </div></div>`;
  }

  function notesView() {
    const notes = [...state.notes].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    if (!notes.length) {
      return `<div class="notes-empty"><div>${icons.note}<h2>No notes yet</h2><p>Create a sticky note for ideas, reminders, meeting notes or anything that does not belong in a ticket.</p><button class="button primary" data-action="new-note">${icons.plus}Create first note</button></div></div>`;
    }
    return `<div class="notes-wrap"><div class="notes-grid">${notes.map(noteCardHTML).join("")}</div></div>`;
  }

  function noteCardHTML(note) {
    return `<button class="sticky-note" data-note-id="${note.id}" style="--note-color:${note.color}">
      <span class="sticky-fold"></span>
      <strong>${esc(note.title)}</strong>
      <span class="sticky-body">${esc(note.body)}</span>
      <small>Updated ${formatDate(note.updatedAt, true)}</small>
    </button>`;
  }

  function columnHTML(column, tickets) {
    return `<section class="column" data-column-id="${column.id}">
      <header class="column-head"><span class="column-marker" style="background:${column.color}"></span><strong>${esc(column.name)}</strong><span class="column-count">${tickets.length}</span><button data-action="add-column-ticket" data-column-id="${column.id}" title="Add ticket">${icons.plus}</button></header>
      <div class="cards">
        ${tickets.sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)).map(cardHTML).join("")}
        <button class="add-card" data-action="add-column-ticket" data-column-id="${column.id}">＋ Add ticket</button>
      </div>
    </section>`;
  }

  function cardHTML(ticket) {
    const labelHTML = labelsFor(ticket).slice(0, 3).map(label =>
      `<span class="pill" style="color:${label.color};background:${label.color}1e">${esc(label.name)}</span>`).join("");
    const priority = { low: ["↓", "#64748b"], medium: ["=", "#3b82f6"], high: ["↑", "#f97316"], urgent: ["!", "#ef4444"] }[ticket.priority];
    const assignee = team?.members.find(member => member.id === ticket.assigneeId);
    return `<article class="card" data-ticket-id="${ticket.id}"${team ? ` role="button" tabindex="0" aria-label="${esc(ticket.title)}"` : ""}>
      <div class="card-title">${esc(ticket.title)}</div>
      ${labelHTML ? `<div class="labels">${labelHTML}</div>` : ""}
      ${assignee ? `<span class="card-assignee" title="Assigned to ${esc(assignee.username)}">${esc(assignee.username)}${assignee.active ? "" : " (suspended)"}</span>` : ""}
      <div class="card-meta"><span class="ticket-key">LOC-${ticket.number}</span><span class="spacer"></span>${ticket.comments.length ? `<span>◯ ${ticket.comments.length}</span>` : ""}<span class="priority" style="color:${priority[1]}" title="${ticket.priority} priority">${priority[0]}</span></div>
    </article>`;
  }

  function defaultSprintForNewTicket() {
    if (ui.screen === "sprint") return ui.selectedSprintId;
    if (ui.screen === "backlog") return null;
    return undefined;
  }

  function showNewTicket(columnId = state.columns[0]?.id, sprintId = defaultSprintForNewTicket()) {
    if (!columnId) return;
    const chosenSprint = sprintId === undefined ? "" : (sprintId || "");
    showModal(`
      <form class="modal" id="new-ticket-form">
        <div class="modal-head"><div><h2>Create ticket</h2><p>Add a task, bug or idea to your board</p></div></div>
        <div class="modal-body">
          ${field("Title", '<input id="new-title" name="title" placeholder="What needs to be done?" autofocus required>')}
          ${field("Description", '<textarea name="description" placeholder="Add useful context or acceptance criteria"></textarea>')}
          <div class="form-grid">
            ${field("Status", `<select name="columnId">${columnOptions(columnId)}</select>`)}
            ${field("Priority", prioritySelect("medium"))}
            ${field("Sprint", sprintOptions(chosenSprint))}
          </div>
          ${team ? selectAssignee() : ""}
          ${state.labels.length ? field("Labels", labelPicker([])) : ""}
        </div>
        <div class="modal-foot"><span class="spacer"></span><button type="button" class="button" data-close-modal>Cancel</button><button class="button primary" type="submit">Create ticket</button></div>
      </form>`);
    setTimeout(() => $("#new-title")?.focus(), 40);
  }

  function showTicket(ticketId) {
    const ticket = state.tickets.find(item => item.id === ticketId);
    if (!ticket) return;
    showModal(`
      <form class="modal wide" id="ticket-form" data-ticket-id="${ticket.id}">
        <div class="modal-head"><span class="ticket-key">LOC-${ticket.number}</span><input class="modal-title-input" name="title" value="${esc(ticket.title)}" aria-label="Title" required></div>
        <div class="modal-body">
          <div class="form-grid">
            ${field("Status", `<select name="columnId">${columnOptions(ticket.columnId)}</select>`)}
            ${field("Priority", prioritySelect(ticket.priority))}
            ${field("Sprint", sprintOptions(ticket.sprintId || ""))}
          </div>
          ${field("Description", `<textarea name="description" placeholder="Add useful context">${esc(ticket.description)}</textarea>`)}
          ${team ? selectAssignee(ticket.assigneeId) : ""}
          ${field(team ? "Shared notes" : "Private notes", `<textarea name="notes" placeholder="${team ? "Notes visible to the team" : "Personal implementation notes"}">${esc(ticket.notes)}</textarea>`)}
          ${state.labels.length ? field("Labels", labelPicker(ticket.labelIds)) : ""}
          <div class="divider"></div>
          <h3 class="section-title">Comments</h3>
          <div id="comment-list">${commentsHTML(ticket)}</div>
          <div class="comment-form"><textarea id="new-comment" placeholder="Add a comment…"></textarea><button type="button" class="button" data-action="add-comment">Comment</button></div>
        </div>
        <div class="modal-foot"><button type="button" class="button danger" data-action="delete-ticket">${icons.trash}Delete ticket</button><span class="created">Created ${formatDate(ticket.createdAt)}</span><span class="spacer"></span><button type="button" class="button" data-close-modal>Cancel</button><button class="button primary" type="submit">Save changes</button></div>
      </form>`);
  }

  function showNewProject() {
    showModal(`
      <form class="modal" id="new-project-form" style="width:min(480px,90vw)">
        <div class="modal-head"><div><h2>Create project</h2><p>Start a separate board with its own tickets, labels and sprints</p></div></div>
        <div class="modal-body">
          ${field("Project name", '<input id="new-project-name" name="name" placeholder="Project name" autofocus required>')}
          <div class="project-appearance-fields">
            ${field("Project emoji (optional)", emojiPicker(""))}
            ${field("Project color", '<input class="project-color-input" type="color" name="color" value="#3b82f6">')}
          </div>
          <p class="created">The project starts with default workflow columns that you can customize independently.</p>
        </div>
        <div class="modal-foot"><span class="spacer"></span><button type="button" class="button" data-close-modal>Cancel</button><button class="button primary" type="submit">Create project</button></div>
      </form>`);
    setTimeout(() => $("#new-project-name")?.focus(), 40);
  }

  function showNoteEditor(noteId = null) {
    const note = noteId ? state.notes.find(item => item.id === noteId) : null;
    const selectedColor = note?.color || noteColors[0].value;
    showModal(`
      <form class="modal note-editor" id="note-form" data-note-id="${note?.id || ""}">
        <div class="modal-head"><div><h2>${note ? "Edit note" : "New note"}</h2><p>${esc(projectDisplayName(state))} notebook</p></div></div>
        <div class="modal-body">
          ${field("Title", `<input id="note-title" name="title" value="${esc(note?.title || "")}" placeholder="Note title" autofocus required>`)}
          ${field("Note", `<textarea class="note-body-input" name="body" placeholder="Write anything you want to remember…" required>${esc(note?.body || "")}</textarea>`)}
          ${field("Sticky color", noteColorPicker(selectedColor))}
        </div>
        <div class="modal-foot">
          ${note ? `<button type="button" class="button danger" data-action="delete-note">${icons.trash}Delete note</button>` : ""}
          <span class="spacer"></span>
          <button type="button" class="button" data-close-modal>Cancel</button>
          <button class="button primary" type="submit">${note ? "Save note" : "Create note"}</button>
        </div>
      </form>`);
    setTimeout(() => $("#note-title")?.focus(), 40);
  }

  function noteColorPicker(selectedColor) {
    return `<div class="note-color-picker">
      <input type="hidden" name="color" value="${selectedColor}">
      ${noteColors.map(color => `<button type="button" class="note-color-choice ${color.value === selectedColor ? "selected" : ""}" data-note-color="${color.value}" style="--choice-color:${color.value}" title="${color.name}"></button>`).join("")}
    </div>`;
  }

  function commentsHTML(ticket) {
    if (!ticket.comments.length) return '<p class="created">No comments yet.</p>';
    return ticket.comments.map(comment => `<div class="comment"><div class="comment-head"><span>● ${esc(team ? (team.members.find(member => member.id === comment.authorId)?.username || "Team member") : "Local user")}</span><span>${formatDate(comment.createdAt, true)}</span></div><p>${esc(comment.body)}</p></div>`).join("");
  }

  function field(label, control) {
    return `<div class="field"><label>${label}</label>${control}</div>`;
  }

  function emojiPicker(selectedEmoji) {
    return `<div class="emoji-picker-control">
      <input type="hidden" name="emoji" value="${esc(selectedEmoji)}">
      <button type="button" class="emoji-picker-trigger" data-action="toggle-emoji-picker">
        <span class="emoji-preview">${selectedEmoji ? esc(selectedEmoji) : "＋"}</span>
        <span class="emoji-picker-label">${selectedEmoji ? "Change emoji" : "Choose emoji"}</span>
      </button>
      <div class="emoji-picker-popover">
        <button type="button" class="emoji-option emoji-none" data-emoji-value="" title="No emoji">None</button>
        ${projectEmojis.map(emoji => `<button type="button" class="emoji-option ${emoji === selectedEmoji ? "selected" : ""}" data-emoji-value="${esc(emoji)}">${esc(emoji)}</button>`).join("")}
      </div>
    </div>`;
  }

  function columnOptions(selected) {
    return state.columns.map(column => `<option value="${column.id}" ${column.id === selected ? "selected" : ""}>${esc(column.name)}</option>`).join("");
  }

  function prioritySelect(selected) {
    const values = [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["urgent", "Urgent"]];
    return `<select name="priority">${values.map(([value,label]) => `<option value="${value}" ${value === selected ? "selected" : ""}>${label}</option>`).join("")}</select>`;
  }

  function sprintOptions(selected) {
    return `<select name="sprintId"><option value="" ${!selected ? "selected" : ""}>Backlog</option>${state.sprints.map(sprint => `<option value="${sprint.id}" ${sprint.id === selected ? "selected" : ""}>${esc(sprint.name)}</option>`).join("")}</select>`;
  }

  function labelPicker(selectedIds) {
    return `<div class="label-picker">${state.labels.map(label => {
      const selected = selectedIds.includes(label.id);
      return `<button type="button" class="label-choice ${selected ? "selected" : ""}" data-label-id="${label.id}" style="${selected ? `color:${label.color};border-color:${label.color}66;background:${label.color}1e` : ""}">${selected ? "✓ " : ""}${esc(label.name)}</button>`;
    }).join("")}</div>`;
  }

  function selectedLabels(form) {
    return $$(".label-choice.selected", form).map(button => button.dataset.labelId);
  }

  function showSettings(tab = ui.settingsTab) {
    ui.settingsTab = tab;
    showModal(`
      <div class="modal settings-modal">
        <div class="modal-head"><div><h2>Manage workspace</h2><p>Customize the workflow for this project</p></div><span style="flex:1"></span><button class="button" data-close-modal>Done</button></div>
        <div class="settings-layout">
          <nav class="settings-nav">${["project","columns","labels","sprints"].map(item => `<button class="${ui.settingsTab === item ? "active" : ""}" data-settings-tab="${item}">${item[0].toUpperCase() + item.slice(1)}</button>`).join("")}</nav>
          <section class="settings-content" id="settings-content">${settingsContent()}</section>
        </div>
      </div>`);
  }

  function settingsContent() {
    if (ui.settingsTab === "project") return projectSettings();
    if (ui.settingsTab === "labels") return labelsSettings();
    if (ui.settingsTab === "sprints") return sprintsSettings();
    return columnsSettings();
  }

  function projectSettings() {
    return `<h3>Project</h3><p>Rename this project or create another independent workspace.</p>
      <form id="project-settings-form">
        ${field("Project name", `<input name="name" value="${esc(state.name)}" required>`)}
        <div class="project-appearance-fields">
          ${field("Project emoji (optional)", emojiPicker(state.emoji))}
          ${field("Project color", `<input class="project-color-input" type="color" name="color" value="${state.color}">`)}
        </div>
        <button class="button primary" type="submit">Save project</button>
      </form>
      <div class="divider"></div>
      <h3 style="margin-bottom:5px">Project management</h3>
      <p class="created" style="margin-bottom:13px">You currently have ${portfolio.projects.length} project${portfolio.projects.length === 1 ? "" : "s"}. Each project has separate tickets, columns, labels and sprints.</p>
      <div style="display:flex;gap:8px">
        <button class="button" data-action="new-project">${icons.plus}Create project</button>
        <button class="button danger" data-action="delete-project" ${portfolio.projects.length === 1 ? "disabled" : ""}>${icons.trash}Delete current project</button>
      </div>`;
  }

  function columnsSettings() {
    return `<h3>Workflow columns</h3><p>Add, rename, color and reorder the stages on every board.</p>
      <div>${state.columns.map((column,index) => `<div class="setting-row" data-column-row="${column.id}">
        <input class="color-select" type="color" value="${column.color}" aria-label="Color">
        <input class="setting-name" value="${esc(column.name)}" aria-label="Column name">
        <button class="mini-button" data-action="move-column-up" ${index === 0 ? "disabled" : ""} title="Move left">${icons.up}</button>
        <button class="mini-button" data-action="move-column-down" ${index === state.columns.length - 1 ? "disabled" : ""} title="Move right">${icons.down}</button>
        <button class="mini-button danger" data-action="delete-column" ${state.columns.length === 1 ? "disabled" : ""} title="Delete">${icons.trash}</button>
      </div>`).join("")}</div>
      <form class="new-row" id="add-column-form"><input type="color" class="color-select" name="color" value="#3b82f6"><input name="name" placeholder="New column name" required><button class="button" type="submit">Add column</button></form>`;
  }

  function labelsSettings() {
    return `<h3>Custom labels</h3><p>Create colored labels to categorize tickets at a glance.</p>
      <div>${state.labels.map(label => `<div class="setting-row" data-label-row="${label.id}"><input class="color-select" type="color" value="${label.color}"><input class="setting-name" value="${esc(label.name)}"><span class="pill" style="color:${label.color};background:${label.color}1e">${esc(label.name)}</span><button class="mini-button danger" data-action="delete-label">${icons.trash}</button></div>`).join("") || '<p class="created">No labels yet.</p>'}</div>
      <form class="new-row" id="add-label-form"><input type="color" class="color-select" name="color" value="#6366f1"><input name="name" placeholder="New label name" required><button class="button" type="submit">Add label</button></form>`;
  }

  function sprintsSettings() {
    return `<h3>Sprints</h3><p>Group tickets into time-boxed iterations while keeping an open backlog.</p>
      <div>${state.sprints.map(sprint => `<div class="setting-row sprint-row" data-sprint-row="${sprint.id}"><span class="status-dot ${sprint.active ? "" : "closed"}"></span><div class="sprint-info"><strong>${esc(sprint.name)}</strong><small>${formatDate(sprint.startDate)} – ${formatDate(sprint.endDate)}${sprint.goal ? ` · ${esc(sprint.goal)}` : ""}</small></div><button class="button" data-action="toggle-sprint">${sprint.active ? "Complete" : "Reopen"}</button><button class="mini-button danger" data-action="delete-sprint">${icons.trash}</button></div>`).join("") || '<p class="created">No sprints yet.</p>'}</div>
      <form id="add-sprint-form" style="margin-top:15px;padding-top:14px;border-top:1px solid var(--border)">
        <div class="form-grid two">${field("Sprint name", '<input name="name" placeholder="Sprint 2" required>')}${field("Goal", '<input name="goal" placeholder="Optional sprint goal">')}</div>
        <div class="form-grid two">${field("Starts", `<input type="date" name="startDate" value="${dateInput(new Date())}" required>`)}${field("Ends", `<input type="date" name="endDate" value="${dateInput(new Date(Date.now() + 14*86400000))}" required>`)}</div>
        <button class="button" type="submit">Create sprint</button>
      </form>`;
  }

  function showModal(html) {
    $("#modal-root").innerHTML = `<div class="modal-backdrop">${html}</div>`;
    if (team) {
      $("#app").inert = true;
      const dialog = $(".modal");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.querySelector('input:not([type="hidden"]), button')?.focus();
    }
  }

  function closeModal() {
    const wasTeamPanel = team && $("#team-title");
    $("#modal-root").innerHTML = "";
    if (team) $("#app").inert = false;
    if (wasTeamPanel) $('[data-action="team"]')?.focus();
  }
  function refreshSettings() { $("#settings-content").innerHTML = settingsContent(); }

  document.addEventListener("click", event => {
    if (!event.target.closest(".emoji-picker-control")) {
      $$(".emoji-picker-control.open").forEach(control => control.classList.remove("open"));
    }

    const projectSelect = event.target.closest(".project-select");
    if (projectSelect) { activateProject(projectSelect.dataset.projectId); return; }

    const noteCard = event.target.closest(".sticky-note");
    if (noteCard) { showNoteEditor(noteCard.dataset.noteId); return; }

    const nav = event.target.closest("[data-screen]");
    if (nav) { ui.screen = nav.dataset.screen; render(); return; }

    const close = event.target.closest("[data-close-modal]");
    if (close) { closeModal(); return; }

    const emojiOption = event.target.closest("[data-emoji-value]");
    if (emojiOption) {
      const control = emojiOption.closest(".emoji-picker-control");
      const emoji = emojiOption.dataset.emojiValue;
      $("input[name='emoji']", control).value = emoji;
      $(".emoji-preview", control).textContent = emoji || "＋";
      $(".emoji-picker-label", control).textContent = emoji ? "Change emoji" : "Choose emoji";
      $$(".emoji-option", control).forEach(option => option.classList.toggle("selected", option.dataset.emojiValue === emoji));
      control.classList.remove("open");
      return;
    }

    const noteColorChoice = event.target.closest("[data-note-color]");
    if (noteColorChoice) {
      const picker = noteColorChoice.closest(".note-color-picker");
      $("input[name='color']", picker).value = noteColorChoice.dataset.noteColor;
      $$(".note-color-choice", picker).forEach(choice => choice.classList.toggle("selected", choice === noteColorChoice));
      return;
    }

    const labelChoice = event.target.closest(".label-choice");
    if (labelChoice) {
      labelChoice.classList.toggle("selected");
      const label = state.labels.find(item => item.id === labelChoice.dataset.labelId);
      const selected = labelChoice.classList.contains("selected");
      labelChoice.textContent = `${selected ? "✓ " : ""}${label.name}`;
      labelChoice.style.cssText = selected ? `color:${label.color};border-color:${label.color}66;background:${label.color}1e` : "";
      return;
    }

    const settingsTab = event.target.closest("[data-settings-tab]");
    if (settingsTab) { showSettings(settingsTab.dataset.settingsTab); return; }

    const actionElement = event.target.closest("[data-action]");
    if (!actionElement) {
      const card = event.target.closest(".card");
      if (card && Date.now() >= suppressCardClickUntil) showTicket(card.dataset.ticketId);
      return;
    }

    const action = actionElement.dataset.action;
    if (action === "team-start") return startTeam();
    if (action === "team-show-login") return showLogin();
    if (action === "team-show-activate") return showLogin(true);
    if (action === "team-logout") return signOutTeam();
    if (action === "team-password") return showPasswordForm();
    if (action === "team-map") return showSsoMapping(actionElement.dataset.memberId);
    if (action === "team-reset") return resetTeamMember(actionElement);
    if (action === "team") return showTeam();
    if (action === "team-retry") return saveTeam();
    if (action === "team-reload") return reloadTeam();
    if (action === "team-download") return downloadTeamDraft();
    if (action === "team-import") return importProjects(readFallback());
    if (action === "team-member") return changeMembership(actionElement);
    if (action === "toggle-emoji-picker") {
      const control = actionElement.closest(".emoji-picker-control");
      const shouldOpen = !control.classList.contains("open");
      $$(".emoji-picker-control.open").forEach(item => item.classList.remove("open"));
      if (shouldOpen) control.classList.add("open");
      return;
    }
    if (action === "settings") showSettings();
    if (action === "settings-sprints") showSettings("sprints");
    if (action === "settings-labels") showSettings("labels");
    if (action === "new-project") showNewProject();
    if (action === "delete-project") deleteProject();
    if (action === "edit-project") editProject(actionElement.dataset.projectId);
    if (action === "new-ticket") showNewTicket();
    if (action === "new-note") showNoteEditor();
    if (action === "add-column-ticket") showNewTicket(actionElement.dataset.columnId);
    if (action === "add-comment") addComment();
    if (action === "delete-ticket") deleteTicket(actionElement.closest("form").dataset.ticketId);
    if (action === "delete-note") deleteNote(actionElement.closest("form").dataset.noteId);
    if (action.startsWith("move-column")) moveColumn(actionElement.closest("[data-column-row]").dataset.columnRow, action.endsWith("up") ? -1 : 1);
    if (action === "delete-column") deleteColumn(actionElement.closest("[data-column-row]").dataset.columnRow);
    if (action === "delete-label") deleteLabel(actionElement.closest("[data-label-row]").dataset.labelRow);
    if (action === "toggle-sprint") toggleSprint(actionElement.closest("[data-sprint-row]").dataset.sprintRow);
    if (action === "delete-sprint") deleteSprint(actionElement.closest("[data-sprint-row]").dataset.sprintRow);
  });

  document.addEventListener("change", event => {
    if (event.target.id === "team-draft-file") return importDraft(event.target.files[0]);
    if (event.target.id === "team-assignee-filter") {
      team.filter = event.target.value;
      render();
      $("#team-assignee-filter")?.focus();
      return;
    }
    if (event.target.id === "sprint-picker") { ui.selectedSprintId = event.target.value; render(); return; }
    const columnRow = event.target.closest("[data-column-row]");
    if (columnRow && (event.target.matches(".setting-name") || event.target.matches(".color-select"))) {
      const column = state.columns.find(item => item.id === columnRow.dataset.columnRow);
      column.name = $(".setting-name", columnRow).value.trim() || column.name;
      column.color = $(".color-select", columnRow).value;
      save("Column updated");
      return;
    }
    const labelRow = event.target.closest("[data-label-row]");
    if (labelRow && (event.target.matches(".setting-name") || event.target.matches(".color-select"))) {
      const label = state.labels.find(item => item.id === labelRow.dataset.labelRow);
      label.name = $(".setting-name", labelRow).value.trim() || label.name;
      label.color = $(".color-select", labelRow).value;
      save("Label updated");
      refreshSettings();
    }
  });

  document.addEventListener("submit", event => {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    if (form.id === "team-login-form") return signInTeam(form, data);
    if (form.id === "team-password-form") return changeTeamPassword(form, data);
    if (form.id === "team-sso-map") return saveSsoMapping(form, data);
    if (form.id === "team-member-form") {
      return issueSetupCode($('button[type="submit"]', form), "/api/team/members", {
        username: data.get("username"),
        ...(team.sso ? { email: data.get("email"), ssoUsername: data.get("ssoUsername") } : {})
      });
    }

    if (form.id === "note-form") {
      const existingNote = state.notes.find(note => note.id === form.dataset.noteId);
      if (existingNote) {
        existingNote.title = data.get("title").trim();
        existingNote.body = data.get("body").trim();
        existingNote.color = data.get("color");
        existingNote.updatedAt = now();
        save("Note saved");
      } else {
        const timestamp = now();
        state.notes.push({
          id: uid(), title: data.get("title").trim(), body: data.get("body").trim(),
          color: data.get("color"), createdAt: timestamp, updatedAt: timestamp
        });
        save("Note created");
      }
      closeModal(); render();
      return;
    }

    if (form.id === "new-project-form") {
      const project = createProject(
        data.get("name").trim(),
        false,
        data.get("emoji").trim(),
        data.get("color")
      );
      portfolio.projects.push(project);
      state = project;
      portfolio.activeProjectId = project.id;
      ui.selectedSprintId = defaultSprintId();
      ui.screen = "kanban";
      save("Project created"); closeModal(); render();
      return;
    }

    if (form.id === "project-settings-form") {
      state.name = data.get("name").trim();
      state.emoji = data.get("emoji").trim();
      state.color = data.get("color");
      save("Project renamed");
      showSettings("project");
      render();
      return;
    }

    if (form.id === "new-ticket-form") {
      state.tickets.push({
        id: uid(), number: state.nextTicketNumber++, title: data.get("title").trim(),
        description: data.get("description").trim(), notes: "", columnId: data.get("columnId"),
        sprintId: data.get("sprintId") || null, labelIds: selectedLabels(form), priority: data.get("priority"),
        ...(team ? { assigneeId: data.get("assigneeId") || null } : {}),
        comments: [], createdAt: now(), updatedAt: now()
      });
      save("Ticket created"); closeModal(); render();
    }

    if (form.id === "ticket-form") {
      const ticket = state.tickets.find(item => item.id === form.dataset.ticketId);
      ticket.title = data.get("title").trim();
      ticket.description = data.get("description").trim();
      ticket.notes = data.get("notes").trim();
      ticket.columnId = data.get("columnId");
      ticket.sprintId = data.get("sprintId") || null;
      ticket.priority = data.get("priority");
      ticket.labelIds = selectedLabels(form);
      if (team) ticket.assigneeId = data.get("assigneeId") || null;
      ticket.updatedAt = now();
      save("Ticket saved"); closeModal(); render();
    }

    if (form.id === "add-column-form") {
      state.columns.push({ id: uid(), name: data.get("name").trim(), color: data.get("color") });
      save("Column added"); refreshSettings();
    }
    if (form.id === "add-label-form") {
      state.labels.push({ id: uid(), name: data.get("name").trim(), color: data.get("color") });
      save("Label added"); refreshSettings();
    }
    if (form.id === "add-sprint-form") {
      const sprint = { id: uid(), name: data.get("name").trim(), goal: data.get("goal").trim(), startDate: data.get("startDate"), endDate: data.get("endDate"), active: true };
      state.sprints.push(sprint);
      ui.selectedSprintId ||= sprint.id;
      save("Sprint created"); refreshSettings();
    }
  });

  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && $(".modal-backdrop")) closeModal();
    if (team && (event.key === "Enter" || event.key === " ") && event.target.classList?.contains("card")) {
      event.preventDefault();
      showTicket(event.target.dataset.ticketId);
    }
  });

  document.addEventListener("mousedown", event => {
    const card = event.target.closest(".card");
    if (!card || event.button !== 0) return;
    pointerDrag = {
      ticketId: card.dataset.ticketId,
      card,
      startX: event.clientX,
      startY: event.clientY,
      moved: false
    };
  });

  document.addEventListener("mousemove", event => {
    if (!pointerDrag) return;
    const distance = Math.hypot(event.clientX - pointerDrag.startX, event.clientY - pointerDrag.startY);
    if (!pointerDrag.moved && distance < 6) return;
    pointerDrag.moved = true;
    event.preventDefault();
    pointerDrag.card.classList.add("dragging");
    document.body.classList.add("dragging-ticket");
    const targetColumn = document.elementFromPoint(event.clientX, event.clientY)?.closest(".column");
    $$(".column.drag-over").forEach(column => column.classList.toggle("drag-over", column === targetColumn));
  });

  document.addEventListener("mouseup", event => {
    if (!pointerDrag) return;
    const drag = pointerDrag;
    pointerDrag = null;
    drag.card.classList.remove("dragging");
    document.body.classList.remove("dragging-ticket");
    $$(".column.drag-over").forEach(column => column.classList.remove("drag-over"));
    if (!drag.moved) return;

    suppressCardClickUntil = Date.now() + 250;
    const targetColumn = document.elementFromPoint(event.clientX, event.clientY)?.closest(".column");
    const ticket = state.tickets.find(item => item.id === drag.ticketId);
    if (ticket && targetColumn && ticket.columnId !== targetColumn.dataset.columnId) {
      ticket.columnId = targetColumn.dataset.columnId;
      ticket.updatedAt = now();
      save("Ticket moved");
      render();
    }
  });

  function addComment() {
    const form = $("#ticket-form");
    const input = $("#new-comment");
    const body = input.value.trim();
    if (!body) return;
    const ticket = state.tickets.find(item => item.id === form.dataset.ticketId);
    ticket.comments.push({ id: uid(), body, createdAt: now(), ...(team ? { authorId: team.me.id } : {}) });
    ticket.updatedAt = now();
    input.value = "";
    $("#comment-list").innerHTML = commentsHTML(ticket);
    save("Comment added");
  }

  function deleteTicket(id) {
    const ticket = state.tickets.find(item => item.id === id);
    if (!ticket || !confirm(`Delete LOC-${ticket.number}? This cannot be undone.`)) return;
    state.tickets = state.tickets.filter(item => item.id !== id);
    save("Ticket deleted"); closeModal(); render();
  }

  function deleteNote(id) {
    const note = state.notes.find(item => item.id === id);
    if (!note || !confirm(`Delete note “${note.title}”? This cannot be undone.`)) return;
    state.notes = state.notes.filter(item => item.id !== id);
    save("Note deleted"); closeModal(); render();
  }

  function deleteProject() {
    if (portfolio.projects.length === 1) return;
    if (!confirm(`Delete project “${state.name}” and all of its tickets? This cannot be undone.`)) return;
    const deletedId = state.id;
    portfolio.projects = portfolio.projects.filter(project => project.id !== deletedId);
    state = portfolio.projects[0];
    portfolio.activeProjectId = state.id;
    ui.selectedSprintId = defaultSprintId();
    ui.screen = "kanban";
    save("Project deleted"); closeModal(); render();
  }

  function editProject(projectId) {
    const project = portfolio.projects.find(item => item.id === projectId);
    if (!project) return;
    state = project;
    portfolio.activeProjectId = project.id;
    ui.selectedSprintId = defaultSprintId();
    if (!team) save();
    render();
    showSettings("project");
  }

  function moveColumn(id, offset) {
    const index = state.columns.findIndex(item => item.id === id);
    const destination = index + offset;
    if (index < 0 || destination < 0 || destination >= state.columns.length) return;
    [state.columns[index], state.columns[destination]] = [state.columns[destination], state.columns[index]];
    save("Columns reordered"); refreshSettings();
  }

  function deleteColumn(id) {
    if (state.columns.length === 1) return;
    const column = state.columns.find(item => item.id === id);
    if (!confirm(`Delete “${column.name}”? Its tickets will move to the nearest column.`)) return;
    const index = state.columns.findIndex(item => item.id === id);
    const fallback = state.columns[index === 0 ? 1 : index - 1].id;
    state.tickets.forEach(ticket => { if (ticket.columnId === id) ticket.columnId = fallback; });
    state.columns.splice(index, 1);
    save("Column deleted"); refreshSettings();
  }

  function deleteLabel(id) {
    const label = state.labels.find(item => item.id === id);
    if (!confirm(`Delete label “${label.name}”?`)) return;
    state.labels = state.labels.filter(item => item.id !== id);
    state.tickets.forEach(ticket => ticket.labelIds = ticket.labelIds.filter(labelId => labelId !== id));
    save("Label deleted"); refreshSettings();
  }

  function toggleSprint(id) {
    const sprint = state.sprints.find(item => item.id === id);
    sprint.active = !sprint.active;
    save(sprint.active ? "Sprint reopened" : "Sprint completed"); refreshSettings();
  }

  function deleteSprint(id) {
    const sprint = state.sprints.find(item => item.id === id);
    if (!confirm(`Delete sprint “${sprint.name}”? Its tickets will return to the backlog.`)) return;
    state.sprints = state.sprints.filter(item => item.id !== id);
    state.tickets.forEach(ticket => { if (ticket.sprintId === id) ticket.sprintId = null; });
    if (ui.selectedSprintId === id) ui.selectedSprintId = state.sprints[0]?.id || null;
    save("Sprint deleted"); refreshSettings();
  }

  window.cardloftNewTicket = () => { if (state) showNewTicket(); };
  if (team) {
    startTeam();
    window.addEventListener("beforeunload", event => {
      if (team.dirty || team.saving) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
  } else {
    save();
    render();
  }
})();
