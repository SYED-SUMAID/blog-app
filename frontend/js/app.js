(() => {
  "use strict";

  // The Docker Compose setup exposes FastAPI on port 8000. Override this
  // value with window.JOURNAL_API_BASE before this script if your API is elsewhere.
  const API_PROTOCOL = location.protocol === "file:" ? "http:" : location.protocol;
  const API_BASE = (window.JOURNAL_API_BASE || document.querySelector('meta[name="journal-api-base"]')?.content || `${API_PROTOCOL}//${location.hostname || "127.0.0.1"}:8000`).replace(/\/$/, "");
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k) { try { return window.localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { window.localStorage.setItem(k, v); } catch {} },
    del(k) { try { window.localStorage.removeItem(k); } catch {} }
  };

  let token = store.get("access_token") || "";
  let currentUser = null;
  let blogs = [];
  let currentBlog = null;
  let authMode = "login";
  let activeFilter = "All";
  let searchTerm = "";
  let likedBlogs = new Set();
  let followedUsers = new Set();
  let toastTimer = null;
  let reading = { v: 3, progress: {}, days: [], marks: {}, hl: [], del: [] };

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({
      "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
    })[c]);
  }
  // Keeps Arabic phrases inside English text intact: brackets stay in place and the phrase never splits across lines.
  const ARABIC = "\\u0600-\\u06FF\\u0750-\\u077F\\u08A0-\\u08FF\\uFB50-\\uFDFF\\uFE70-\\uFEFF";
  const ARABIC_RUN = new RegExp(`[${ARABIC}]+(?:[ \\u00A0\\u200C\\u200D]+[${ARABIC}]+)*`, "g");
  function bidi(html) { return html.replace(ARABIC_RUN, run => `<span class="ar" lang="ar" dir="rtl">${run}</span>`); }
  // Story categories. A story's category comes from blog.category when the API sends one,
  // then from a [[category:Name]] line written by the editor, then from its words.
  // Filter chips and card labels are built from this list. When the backend is connected, send a `category` field on each blog and keep these names in sync.
  const CATEGORIES = ["Technology", "History", "Religion", "Fashion", "Markets", "Lifestyle", "General"];
  const CATEGORY_MARKER = /^\s*\[\[category:\s*([A-Za-z]+)\s*\]\]\s*/;
  const CATEGORY_HINTS = {
    Technology: /\b(?:tech\w*|software|ai|artificial|app|apps|digital|internet|computer\w*|cod(?:e|ing)|data|robot\w*|gadget\w*|smartphone\w*|cyber\w*|startup\w*|algorithm\w*|online)\b/gi,
    History: /\b(?:histor\w+|ancient|empire\w*|dynast\w+|civili[sz]ation\w*|century|centuries|medieval|war|wars|revolution\w*|heritage|era)\b/gi,
    Religion: /\b(?:relig\w+|islam\w*|imam\w*|qur'?an\w*|hadith|faith\w*|pray\w*|allah|god|church|mosque|sunnah|spiritual\w*)\b|[\u0600-\u06FF]+/gi,
    Fashion: /\b(?:fashion\w*|outfit\w*|wardrobe\w*|cloth\w+|designer\w*|runway|couture|apparel|trend\w*|textile\w*)\b/gi,
    Markets: /\b(?:market\w*|stock\w*|invest\w*|econom\w+|financ\w+|trad(?:e|es|ing|er|ers)|crypto\w*|business\w*|inflation|bank\w*|profit\w*)\b/gi,
    Lifestyle: /\b(?:life|habit\w*|mindful\w*|slow\w*|courage|growth|wellbeing|health\w*|routine\w*|calm|self|balance|motivation\w*)\b/gi
  };
  const storyText = (blog) => String(blog.content || "").replace(CATEGORY_MARKER, "");
  // Display only: removes markdown marks such as "# " and *emphasis* that were typed into a story.
  const plain = (text) => String(text || "").replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "").replace(/(\*{1,2})([^*\n]+)\1/g, "$2").replace(/`([^`\n]+)`/g, "$1");
  function withoutTitle(text, title) {
    const t = title.trim(), s = text.trim();
    return t && s.toLowerCase().startsWith(t.toLowerCase()) ? s.slice(t.length).replace(/^[\s:\u2013\u2014-]+/, "") : s;
  }
  function categoryOf(blog) {
    const pick = (value) => CATEGORIES.find(name => name.toLowerCase() === String(value || "").trim().toLowerCase());
    const tagged = pick(blog.category) || pick((String(blog.content || "").match(CATEGORY_MARKER) || [])[1]);
    if (tagged) return tagged;
    const title = plain(blog.title), text = storyText(blog).slice(0, 800);
    let best = "General", top = 0;
    for (const [name, pattern] of Object.entries(CATEGORY_HINTS)) {
      const score = 3 * (title.match(pattern) || []).length + (text.match(pattern) || []).length;
      if (score > top) { best = name; top = score; }
    }
    return best;
  }
  function blogId(blog) { return blog.blog_id ?? blog.id; }
  function userId(user) { return user?.id ?? user?.user_id; }
  // Author name: use whichever field the API sends; for your own stories fall back to the signed-in username.
  function authorName(blog) {
    const direct = blog.author_name || blog.author_username || blog.username || blog.author?.username || blog.author?.name || blog.user?.username || blog.owner?.username || (typeof blog.author === "string" ? blog.author : "");
    if (direct) return String(direct);
    if (currentUser && blog.author_id != null && String(blog.author_id) === String(userId(currentUser))) return String(currentUser.username || currentUser.name || "");
    return "";
  }
  function showToast(message) {
    const el = $("appToast");
    el.textContent = message;
    el.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.display = "none"; }, 3600);
  }
  function setBusy(button, busy, label) {
    if (!button) return;
    if (busy) {
      button.dataset.oldText = button.textContent;
      button.disabled = true;
      button.textContent = label || "Please wait…";
      button.style.opacity = ".7";
    } else {
      button.disabled = false;
      button.textContent = button.dataset.oldText || button.textContent;
      button.style.opacity = "";
      delete button.dataset.oldText;
    }
  }
  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (options.body && !(options.body instanceof FormData) && !(options.body instanceof URLSearchParams)) {
      headers["Content-Type"] = "application/json";
    }
    let response;
    try {
      response = await fetch(API_BASE + path, { ...options, headers });
    } catch (err) {
      throw new Error(`Cannot reach the Journal API at ${API_BASE}. Start the backend and check that port 8000 is reachable.`);
    }
    if (response.status === 401 && token && path !== "/token") {
      clearSession();
      updateNav();
      throw new Error("Your session expired. Please sign in again.");
    }
    if (!response.ok) {
      let message = `Request failed (${response.status})`;
      try {
        const data = await response.json();
        if (typeof data.detail === "string") message = data.detail;
        else if (Array.isArray(data.detail)) message = data.detail.map(x => x.msg).join(", ");
        else if (data.message) message = data.message;
      } catch {}
      const error = new Error(message);
      error.status = response.status;
      throw error;
    }
    if (response.status === 204) return null;
    const type = response.headers.get("content-type") || "";
    return type.includes("application/json") ? response.json() : null;
  }

  function clearSession() {
    token = "";
    currentUser = null;
    store.del("access_token");
    likedBlogs.clear();
    followedUsers.clear();
    loadReading();
  }
  function stateKey(prefix) {
    return `${prefix}_${currentUser?.id ?? currentUser?.username ?? "guest"}`;
  }
  function loadLocalActionState() {
    try {
      likedBlogs = new Set(JSON.parse(store.get(stateKey("journal_likes")) || "[]").map(String));
      followedUsers = new Set(JSON.parse(store.get(stateKey("journal_follows")) || "[]").map(String));
    } catch { likedBlogs = new Set(); followedUsers = new Set(); }
    loadReading();
    scheduleSync();
  }
  function saveLocalActionState() {
    if (!currentUser) return;
    store.set(stateKey("journal_likes"), JSON.stringify([...likedBlogs]));
    store.set(stateKey("journal_follows"), JSON.stringify([...followedUsers]));
  }

  function updateNav() {
    const authButton = $("authNavButton");
    const signOut = $("signOutButton");
    if (token && currentUser) {
      const name = String(currentUser.username || "Account");
      authButton.className = "account-btn";
      authButton.innerHTML = `<span class="av" aria-hidden="true">${esc(name.charAt(0).toUpperCase())}</span><span class="name">${esc(name)}</span>`;
      authButton.setAttribute("aria-label", `Signed in as ${name}`);
      authButton.title = `Signed in as ${name}`;
      authButton.disabled = true;
      signOut.classList.remove("hidden");
    } else {
      authButton.className = "app-btn secondary sm";
      authButton.textContent = "Sign in";
      authButton.removeAttribute("aria-label");
      authButton.title = "Sign in to Journal";
      authButton.disabled = false;
      signOut.classList.add("hidden");
    }
  }
  function setWriting(on) { document.body.classList.toggle("writing", on); }
  async function loadMe() {
    if (!token) { currentUser = null; updateNav(); return; }
    try {
      currentUser = await api("/user/me");
      loadLocalActionState();
    } catch {
      clearSession();
    }
    updateNav();
  }

  function showStories({ query = "", focus = false, navigate = true } = {}) {
    const fromArticle = !$("articlePage").classList.contains("hidden");
    stopReading();
    if (!document.body.classList.contains("stories-page") || location.hash === "#library") {
      document.body.classList.add("stories-page");
      if (navigate) history.pushState({ journalPage: "stories" }, "", "#stories");
    }
    $("latest-stories").hidden = false;
    $("libraryPage").hidden = true;
    $("articlePage").classList.add("hidden");
    $("editorPanel").classList.add("hidden");
    setWriting(false);
    searchTerm = query.trim();
    $("blogQuery").value = query;
    renderBlogs();
    window.scrollTo({ top: fromArticle ? listScroll : 0, behavior: "auto" });
    if (focus) setTimeout(() => $("blogQuery").focus(), 150);
  }
  function showHome({ navigate = true } = {}) {
    stopReading();
    document.body.classList.remove("stories-page");
    $("articlePage").classList.add("hidden");
    $("editorPanel").classList.add("hidden");
    $("latest-stories").hidden = true;
    $("libraryPage").hidden = true;
    setWriting(false);
    if (navigate && /^#(stories$|library$|story-)/.test(location.hash)) {
      history.pushState({ journalPage: "home" }, "", location.pathname + location.search);
    }
    window.scrollTo({ top: 0, behavior: "auto" });
    loadHomeLatest();
  }
  async function refreshBlogs() {
    const grid = $("grid");
    grid.innerHTML = SKELETON.repeat(4);
    $("count").textContent = "";
    setFeedEnd("");
    feedDone = false; feedLoading = false; feedError = false; nextCursor = null; shownCount = 0;
    const ticket = ++feedTicket; // ignore an answer that belongs to an older refresh
    try {
      const first = await fetchBatch(null);
      if (ticket !== feedTicket) return;
      seenIds = new Set(first.map(b => Number(blogId(b))));
      blogs = first.filter(matches);
      nextCursor = first.length ? Number(blogId(first[first.length - 1])) : null;
      feedDone = first.length < BATCH;
      renderBlogs();
    } catch (error) {
      blogs = [];
      feedDone = true;
      $("count").textContent = "";
      grid.innerHTML = `<div class="connection-note"><b>Stories could not be loaded.</b><br>${esc(error.message)}<br><button class="ghost-btn" id="retryStories" type="button">Try again</button></div>`;
      $("retryStories").addEventListener("click", refreshBlogs);
    }
  }
  const BATCH = 8; // stories per request (cursor paging)
  let nextCursor = null, feedDone = false, feedLoading = false, feedError = false;
  let shownCount = 0, feedKey = "", feedTicket = 0, listScroll = 0, seenIds = new Set();
  const COVER_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="M21 16l-5-5-8 9"/></svg>';
  const SKELETON = '<div class="skel" aria-hidden="true"><i></i><i></i><i></i><i class="s"></i></div>';
  function renderWriters() {
    if (searchTerm) return; // keep the list steady while a writer or search is being viewed
    const count = new Map();
    blogs.forEach(b => { const n = String(authorName(b) || "").trim(); if (n) count.set(n, (count.get(n) || 0) + 1); });
    const top = [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
    $("writersCard").hidden = !top.length;
    $("writersList").innerHTML = top.map(([n, c]) =>
      `<li><button class="writer" type="button" data-writer="${esc(n)}"><span class="av" aria-hidden="true">${esc(n.charAt(0).toUpperCase())}</span><span class="w-name">${esc(n)}</span><span class="w-count">${c}</span></button></li>`
    ).join("");
  }
  function renderBlogs({ append = false } = {}) {
    const grid = $("grid");
    // The filter bar always lists every category so it stays stable once the backend supplies them.
    const present = CATEGORIES;
    const filtered = blogs.filter(matches); // filtering is also done here, so a topic switch never flashes the old list
    $("chips").innerHTML = ["All", ...present].map(category =>
      `<button class="chip" type="button" data-filter="${category}" aria-pressed="${activeFilter === category}">${category}</button>`
    ).join("");
    $("railTopics").innerHTML = ["All", ...present].map(category =>
      `<button class="rail-link" type="button" data-filter="${category}" aria-pressed="${activeFilter === category}">${category}</button>`
    ).join("");
    renderWriters();
    renderStreak();
    $("count").textContent = feedDone && filtered.length ? `${filtered.length} ${filtered.length === 1 ? "story" : "stories"}` : "";
    const key = `${activeFilter}|${searchTerm}`;
    const keyChanged = key !== feedKey;
    if (keyChanged) feedKey = key;
    if (!filtered.length && !feedDone && !feedError) { // nothing matched in the batches so far, keep paging instead of showing "0 stories"
      grid.innerHTML = SKELETON.repeat(3);
      shownCount = 0;
      syncFeedEnd();
      loadMore();
      return;
    }
    if (!filtered.length) {
      grid.innerHTML = (searchTerm || activeFilter !== "All")
        ? `<p class="none">${searchTerm ? `No stories match \u201c${esc(searchTerm)}\u201d${activeFilter === "All" ? "" : ` in ${esc(activeFilter)}`}. Try another word.` : `No ${esc(activeFilter)} stories yet.`}</p>`
        : `<p class="none">No stories have been published yet. Be the first to share one.</p>`;
      shownCount = 0;
      syncFeedEnd();
      maybeLoadMore();
      return;
    }
    const card = (blog, i) => {
      const id = Number(blogId(blog));
      const rawTitle = plain(blog.title).trim();
      const title = bidi(esc(rawTitle || "Untitled story"));
      const body = withoutTitle(plain(storyText(blog)), rawTitle).replace(/\s+/g, " ");
      const excerpt = bidi(esc(body.length > 220 ? body.slice(0, 220).replace(/\s+\S*$/, "") + "…" : body));
      const authorRaw = authorName(blog);
      const author = esc(authorRaw || "Journal member");
      const initial = esc((authorRaw || "J").charAt(0).toUpperCase());
      const minutes = Math.max(1, Math.ceil(storyText(blog).trim().split(/\s+/).filter(Boolean).length / 220));
      const d = new Date(blog.created_at || blog.published_at || blog.date || "");
      const when = isNaN(d) ? "" : d.toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });
      const cat = esc(categoryOf(blog));
      const rec = reading.progress[String(id)];
      const readState = rec && rec.done ? '<span class="read-state done">Finished</span>' : "";
      // Cover image: the backend can send image_url / cover_image / image / thumbnail.
      const src = blog.image_url || blog.cover_image || blog.image || blog.thumbnail || "";
      const media = src
        ? `<div class="media"><img src="${esc(assetUrl(src))}" alt="" loading="lazy" decoding="async"></div>`
        : `<div class="media media--empty" aria-hidden="true">${COVER_ICON}</div>`; // slot is kept so covers drop in without a layout change
      return `<article class="card">
        <div class="body">
          <div class="card-author"><span class="av" aria-hidden="true">${initial}</span><b>${author}</b>${when ? `<small>${when}</small>` : ""}</div>
          <h3><button class="lnk" type="button" data-open-blog="${id}">${title}</button></h3>
          <p>${excerpt}</p>
          <div class="card-foot"><span class="tagc" data-cat="${cat}">${cat}</span><span>${minutes} min read</span>${readState}</div>
        </div>${media}
      </article>`;
    };
    if (append && !keyChanged && shownCount > 0 && shownCount <= filtered.length) {
      grid.insertAdjacentHTML("beforeend", filtered.slice(shownCount).map(card).join(""));
    } else {
      grid.innerHTML = filtered.map(card).join("");
    }
    shownCount = filtered.length;
    syncFeedEnd();
    maybeLoadMore();
  }
  // ---- Endless feed: cursor paging (each request asks for stories older than the last one we have) ----
  // Topics: the backend filters on the blog.category column, but older and dummy stories have that column empty, while the
  // cards show a topic guessed from the words (categoryOf). So topics are filtered here, with the same rule the cards use.
  // Once every story has a real category (see the backfill SQL), set this to true to let the server do the filtering.
  const SERVER_CATEGORY_FILTER = false;
  // Search is left to the server (it also matches author username and category, which this page cannot see).
  function matches(blog) {
    return activeFilter === "All" || categoryOf(blog) === activeFilter;
  }
  async function fetchBatch(cursor) {
    const q = new URLSearchParams({ limit: String(BATCH) });
    if (cursor) q.set("cursor", String(cursor));
    if (searchTerm) q.set("q", searchTerm);
    if (SERVER_CATEGORY_FILTER && activeFilter !== "All") q.set("category", activeFilter);
    const data = await api("/blogs?" + q.toString());
    return Array.isArray(data) ? data : [];
  }
  function setFeedEnd(state) {
    const el = $("feedEnd");
    if (state === "loading") el.innerHTML = SKELETON + SKELETON;
    else if (state === "done") el.innerHTML = '<p class="feed-note">You\u2019re all caught up.</p>';
    else if (state === "error") el.innerHTML = '<p class="feed-note">Couldn\u2019t load more stories. <button class="ghost-btn" id="feedRetry" type="button">Try again</button></p>';
    else el.innerHTML = "";
  }
  function syncFeedEnd() { setFeedEnd(feedError ? "error" : feedLoading ? "loading" : feedDone && blogs.length ? "done" : ""); }
  function maybeLoadMore() {
    const sentinel = $("feedSentinel");
    if (!sentinel || feedDone || feedLoading || feedError || $("latest-stories").hidden) return;
    if (sentinel.getBoundingClientRect().top < window.innerHeight + 700) loadMore();
  }
  async function loadMore() {
    if (feedLoading || feedDone || feedError) return;
    const ticket = feedTicket;
    feedLoading = true; syncFeedEnd();
    try {
      const batch = await fetchBatch(nextCursor);
      if (ticket !== feedTicket) return;
      const fresh = batch.filter(b => !seenIds.has(Number(blogId(b))));
      fresh.forEach(b => seenIds.add(Number(blogId(b))));
      blogs = blogs.concat(fresh.filter(matches));
      if (batch.length) nextCursor = Number(blogId(batch[batch.length - 1]));
      feedDone = batch.length < BATCH || !fresh.length; // an API that ignores the cursor would otherwise loop forever
      feedLoading = false;
      renderBlogs({ append: true });
    } catch {
      if (ticket !== feedTicket) return;
      feedLoading = false; feedError = true; syncFeedEnd();
    }
  }

  function openAuth(mode = "login") {
    authMode = mode;
    authReturnFocus = document.activeElement;
    updateAuthForm();
    $("authModal").classList.remove("hidden");
    setTimeout(() => $("authUsername").focus(), 50);
  }
  let authReturnFocus = null;
  function closeAuth() {
    $("authModal").classList.add("hidden");
    if (authReturnFocus && authReturnFocus.focus) authReturnFocus.focus();
  }
  $("authModal").setAttribute("role", "dialog");
  $("authModal").setAttribute("aria-modal", "true");
  $("authModal").addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeAuth(); return; }
    if (e.key !== "Tab") return;
    const items = [...$("authModal").querySelectorAll("button,input,a[href],select,textarea")].filter((el) => !el.disabled && el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  function updateAuthForm() {
    const registering = authMode === "register";
    $("authTitle").textContent = registering ? "Join the Journal." : "Welcome back.";
    $("authDescription").textContent = registering
      ? "Create an account and share what you are learning."
      : "Sign in to continue reading, writing and joining the conversation.";
    $("nameGroup").classList.toggle("hidden", !registering);
    $("emailGroup").classList.toggle("hidden", !registering);
    $("authName").required = registering;
    $("authEmail").required = registering;
    $("authPassword").autocomplete = registering ? "new-password" : "current-password";
    $("authSubmit").textContent = registering ? "Create account" : "Sign in";
    $("switchText").textContent = registering ? "Already a member?" : "New to Journal?";
    $("switchAuth").textContent = registering ? "Sign in" : "Create an account";
  }
  async function submitAuth(event) {
    event.preventDefault();
    const button = $("authSubmit");
    setBusy(button, true, authMode === "register" ? "Creating…" : "Signing in…");
    try {
      const username = $("authUsername").value.trim();
      const password = $("authPassword").value;
      if (authMode === "register") {
        await api("/user", {
          method: "POST",
          body: JSON.stringify({
            name: $("authName").value.trim(),
            username,
            email: $("authEmail").value.trim(),
            password
          })
        });
        showToast("Account created. Sign in with your new details.");
        authMode = "login";
        updateAuthForm();
        $("authPassword").value = "";
      } else {
        const form = new URLSearchParams();
        form.set("username", username);
        form.set("password", password);
        const response = await fetch(API_BASE + "/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: form
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.detail || "Invalid username or password.");
        if (!data.access_token) throw new Error("The API did not return an access token.");
        token = data.access_token;
        store.set("access_token", token);
        await loadMe();
        closeAuth();
        updateNav();
        showToast("Welcome to Journal.");
        if (!$("latest-stories").hidden) await refreshBlogs();
        if (pendingWrite) { pendingWrite = false; openEditor(); }
      }
    } catch (error) {
      showToast(error.message);
    } finally {
      setBusy(button, false);
      // Button text is set from the current mode after mode transitions.
      if (!$("authModal").classList.contains("hidden")) $("authSubmit").textContent = authMode === "register" ? "Create account" : "Sign in";
    }
  }
  let pendingWrite = false;
  let editingId = null; // blog id while editing a story, null while writing a new one

  function setEditorMode(editing) {
    $("editorHeading").textContent = editing ? "Edit your story." : "Share a story.";
    $("publishButton").textContent = editing ? "Save changes" : "Publish story";
  }
  function openEditStory() {
    stopReading();
    if (!currentBlog) return;
    editingId = blogId(currentBlog);
    $("editorCategory").value = categoryOf(currentBlog);
    loadCoverForEdit(currentBlog);
    $("editorTitle").value = plain(currentBlog.title).trim();
    $("editorContent").value = storyText(currentBlog).trim();
    $("editorContent").dispatchEvent(new Event("input"));
    setEditorMode(true);
    $("articlePage").classList.add("hidden");
    $("latest-stories").hidden = false;
    $("editorPanel").classList.remove("hidden");
    setWriting(true);
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function openEditor() {
    if (!token || !currentUser) {
      pendingWrite = true;
      openAuth("login");
      return;
    }
    if (editingId !== null) { editingId = null; $("editorForm").reset(); resetCover(); setEditorMode(false); }
    $("latest-stories").hidden = false;
    $("libraryPage").hidden = true;
    $("articlePage").classList.add("hidden");
    $("editorPanel").classList.remove("hidden");
    setWriting(true);
    window.scrollTo({ top: 0, behavior: "auto" });
    $("editorTitle").focus({ preventScroll: true });
  }
  async function publishStory(event) {
    event.preventDefault();
    if (!token) { openAuth("login"); return; }
    const title = $("editorTitle").value.trim();
    const content = $("editorContent").value.trim();
    const category = $("editorCategory").value;
    if (!title || !content) return showToast("Please add both a title and your story.");
    if (!category) return showToast("Please choose a category.");
    const button = $("publishButton");
    setBusy(button, true, "Publishing…");
    try {
      let cover; // undefined = leave the cover as it is; null = remove it; a url = use this image
      if (coverFile) {
        setBusy(button, true, "Uploading image…");
        const form = new FormData();
        form.append("file", coverFile);
        cover = (await api("/uploads/image", { method: "POST", body: form })).url;
        setBusy(button, true, "Publishing…");
      } else if (coverRemoved) cover = null;
      if (editingId !== null) {
        await api(`/blog/${editingId}`, {
          method: "PATCH",
          body: JSON.stringify({ title, content: `[[category:${category}]]

${content}`, category, ...(cover !== undefined ? { cover_image: cover } : {}) })
        });
      } else {
        await api("/blog", {
          method: "POST",
          body: JSON.stringify({ title, content: `[[category:${category}]]\n\n${content}`, ...(cover ? { cover_image: cover } : {}) })
        });
      }
      const wasEditing = editingId !== null;
      editingId = null;
      setEditorMode(false);
      $("editorForm").reset();
      resetCover();
      $("wordCount").textContent = "0 words";
      $("editorPanel").classList.add("hidden");
      showToast(wasEditing ? "Your story was updated." : "Your story is now published.");
      searchTerm = ""; activeFilter = "All"; $("blogQuery").value = "";
      await refreshBlogs();
      showStories();
    } catch (error) {
      showToast(error.message);
    } finally {
      setBusy(button, false);
    }
  }

  async function openArticle(id) {
    stopReading();
    if (!$("latest-stories").hidden) listScroll = window.scrollY;
    $("articlePage").classList.remove("hidden");
    $("latest-stories").hidden = true;
    $("libraryPage").hidden = true;
    $("editorPanel").classList.add("hidden");
    setWriting(false);
    if (location.hash !== `#story-${id}`) { try { history.pushState({ journalPage: "story" }, "", `#story-${id}`); } catch {} }
    $("articleTitle").textContent = "Loading story…";
    $("articleContent").textContent = "";
    $("articleMeta").textContent = "";
    $("articleCover").hidden = true;
    $("commentsList").textContent = "Loading conversation…";
    window.scrollTo({ top: 0, behavior: "auto" }); // instant: a smooth scroll still running would be counted as reading progress
    try {
      const blog = await api(`/blog/${id}`);
      currentBlog = blog;
      const shownTitle = plain(blog.title).trim();
      $("articleTitle").innerHTML = bidi(esc(shownTitle || "Untitled story"));
      document.querySelector(".article-kicker").textContent = categoryOf(blog);
      const cover = blog.image_url || blog.cover_image || blog.image || blog.thumbnail || "";
      $("articleCoverImg").onerror = () => { $("articleCover").hidden = true; };
      $("articleCoverImg").src = assetUrl(cover); $("articleCover").hidden = !cover;
      beginReading(blog, withoutTitle(plain(storyText(blog)), shownTitle));
      $("articleMeta").textContent = `By ${authorName(blog) || "Journal member"}`;
      const ownStory = currentUser && String(userId(currentUser)) === String(blog.author_id);
      $("deleteButton").classList.toggle("hidden", !ownStory);
      $("editButton").classList.toggle("hidden", !ownStory);
      updateArticleActions();
      await loadComments(id);
    } catch (error) {
      $("articleTitle").textContent = "This story could not be opened.";
      $("articleContent").textContent = error.message;
    }
  }
  function updateArticleActions() {
    if (!currentBlog) return;
    const id = String(blogId(currentBlog));
    const author = String(currentBlog.author_id);
    $("likeButton").textContent = likedBlogs.has(id) ? "♥ Liked" : "♡ Like";
    $("likeButton").setAttribute("aria-pressed", String(likedBlogs.has(id)));
    $("followButton").textContent = followedUsers.has(author) ? "Following" : "Follow author";
    // Authors see Delete on their own story; everyone else sees Follow.
    const ownStory = !!currentUser && String(userId(currentUser)) === author;
    $("deleteButton").classList.toggle("hidden", !ownStory);
    $("editButton").classList.toggle("hidden", !ownStory);
    $("followButton").classList.toggle("hidden", ownStory);
  }
  async function loadComments(id) {
    try {
      const comments = await api(`/blog/${id}/comments`);
      if (!Array.isArray(comments) || !comments.length) {
        $("commentsList").innerHTML = `<p class="app-status">No comments yet. Start the conversation.</p>`;
        return;
      }
      $("commentsList").innerHTML = comments.map(comment =>
        `<div class="comment-item"><b>${esc(comment.commenter_name || comment.username || comment.author_name || "Journal member")}</b><p>${esc(comment.text || "")}</p></div>`
      ).join("");
    } catch (error) {
      $("commentsList").innerHTML = `<p class="app-status">${esc(error.message)}</p>`;
    }
  }
  async function postComment(event) {
    event.preventDefault();
    if (!token) { openAuth("login"); return; }
    if (!currentBlog) return;
    const input = $("commentInput");
    const text = input.value.trim();
    if (!text) return;
    try {
      await api(`/blog/${blogId(currentBlog)}/comment`, {
        method: "POST",
        body: JSON.stringify({ text })
      });
      input.value = "";
      showToast("Comment posted.");
      await loadComments(blogId(currentBlog));
    } catch (error) { showToast(error.message); }
  }
  async function toggleLike() {
    if (!token) { openAuth("login"); return; }
    if (!currentBlog) return;
    const id = String(blogId(currentBlog));
    try {
      if (likedBlogs.has(id)) {
        await api(`/blog/${id}/like`, { method: "DELETE" });
        likedBlogs.delete(id);
        showToast("Like removed.");
      } else {
        try {
          await api(`/blog/${id}/like`, { method: "POST" });
        } catch (error) {
          if (error.status === 400 && /already liked/i.test(error.message)) {
            likedBlogs.add(id);
            saveLocalActionState();
            updateArticleActions();
            return showToast("You already liked this story.");
          }
          throw error;
        }
        likedBlogs.add(id);
        showToast("You liked this story.");
      }
      saveLocalActionState();
      updateArticleActions();
    } catch (error) { showToast(error.message); }
  }
  async function toggleFollow() {
    if (!token) { openAuth("login"); return; }
    if (!currentBlog) return;
    const author = String(currentBlog.author_id);
    try {
      if (followedUsers.has(author)) {
        await api(`/user/${author}/follow`, { method: "DELETE" });
        followedUsers.delete(author);
        showToast("You unfollowed this author.");
      } else {
        try {
          await api(`/user/${author}/follow`, { method: "POST" });
        } catch (error) {
          if (error.status === 400 && /already following/i.test(error.message)) {
            followedUsers.add(author);
            saveLocalActionState();
            updateArticleActions();
            return showToast("You already follow this author.");
          }
          throw error;
        }
        followedUsers.add(author);
        showToast("You are now following this author.");
      }
      saveLocalActionState();
      updateArticleActions();
    } catch (error) { showToast(error.message); }
  }
  async function deleteStory() {
    if (!currentBlog || !confirm("Delete this story permanently?")) return;
    try {
      await api(`/blog/${blogId(currentBlog)}`, { method: "DELETE" });
      currentBlog = null;
      showToast("Your story has been deleted.");
      await refreshBlogs();
      showStories({ query: searchTerm });
    } catch (error) { showToast(error.message); }
  }

  // ---- Reading: progress, streak and marked lines. Kept on this device, per account (guests share one bucket). ----
  // Progress = the smaller of (a) how far you have scrolled and (b) how much of a realistic reading time you have actually spent here.
  // So opening a story, or flicking to the bottom, gives almost nothing. Finished = 90% of both.
  const RESUME_MAX = 0.95; // beyond this you are at the end, so there is nothing to resume
  const FLAME = '<svg class="flame" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2c.6 3.4 4.8 5.4 4.8 10.2A4.8 4.8 0 0 1 12 17a4.8 4.8 0 0 1-4.8-4.8c0-1.9.9-3.3 1.9-4.3.1 1.6.8 2.5 1.8 2.8C10.4 8 10.6 5 12 2zm0 17.5c2.4 0 4.4-1.2 5.2-3.2.4 2-.9 5.7-5.2 5.7s-5.6-3.7-5.2-5.7c.8 2 2.8 3.2 5.2 3.2z"/></svg>';
  let lastSaved = 0, trackOn = false, moved = false, resumeP = 0, bodyText = "", saveTimer = 0, selTimer = 0, ticking = false;
  let pending = null, activeMark = -1;
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const calmMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  function loadReading() {
    try {
      const r = JSON.parse(store.get(stateKey("journal_reading")) || "{}");
      const ok = r.v === 3; // earlier versions guessed progress and finished from scrolling; that history was misleading, so it is dropped once (marked lines and highlights are kept)
      reading = { v: 3, progress: ok ? r.progress || {} : {}, days: ok && Array.isArray(r.days) ? r.days : [], marks: r.marks || {}, hl: Array.isArray(r.hl) ? r.hl : [], del: Array.isArray(r.del) ? r.del : [] };
    } catch { reading = { v: 3, progress: {}, days: [], marks: {}, hl: [], del: [] }; }
  }
  function saveReading() { store.set(stateKey("journal_reading"), JSON.stringify(reading)); }
  function queueSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveReading, 500); }

  // Streak = consecutive days with at least one finished story. Today not read yet? The streak is still alive until midnight.
  function streakInfo() {
    const set = new Set(reading.days), d = new Date();
    const today = set.has(dayKey(d));
    if (!today) d.setDate(d.getDate() - 1);
    let n = 0;
    while (set.has(dayKey(d))) { n++; d.setDate(d.getDate() - 1); }
    return { n, today };
  }
  function renderStreak() {
    const el = $("streakChip");
    if (!el) return;
    const { n, today } = streakInfo();
    const finished = Object.values(reading.progress).filter(r => r.done).length;
    if (!n && !finished) { el.innerHTML = `${FLAME}<span class="st-text">Mark a story as finished to start your streak.</span>`; el.hidden = false; return; }
    let dots = "";
    for (let i = 6; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      dots += `<i class="${reading.days.includes(dayKey(d)) ? "on" : ""}${i === 0 ? " now" : ""}" title="${d.toLocaleDateString("en", { weekday: "long" })}"></i>`;
    }
    const label = n ? `${n}-day streak` : "No streak yet";
    el.innerHTML = `${FLAME}<span class="st-text"><b>${label}</b>${today ? "" : " \u00b7 finish a story today to keep it going"}</span><span class="st-dots" aria-hidden="true">${dots}</span><span class="st-text">${finished} finished</span>`;
    el.hidden = false;
  }

  // Article body: plain text with marked ranges wrapped in <mark>. Offsets are character positions in bodyText.
  function paintBody() {
    const id = String(blogId(currentBlog)), marks = reading.marks[id] || [];
    let html = "", pos = 0;
    marks.forEach(([s, e], i) => {
      if (s > pos) html += bidi(esc(bodyText.slice(pos, s)));
      html += `<mark class="hl" data-i="${i}">${bidi(esc(bodyText.slice(s, e)))}</mark>`;
      pos = e;
    });
    $("articleContent").innerHTML = html + bidi(esc(bodyText.slice(pos)));
    const n = marks.length;
    $("hlCount").textContent = n ? `${n} marked ${n === 1 ? "line" : "lines"}` : "Select any line in the story to mark it.";
  }
  function readFraction() {
    const r = $("articleContent").getBoundingClientRect();
    return r.height ? Math.max(0, Math.min(1, (window.innerHeight * 0.65 - r.top) / r.height)) : 0; // a "reading line" 65% down the screen
  }
  // The app can see scrolling, but it cannot know whether anyone read. So there is no read-percentage and nothing finishes by itself:
  // it only remembers where you stopped (for Resume and Continue reading), and "finished" is always your own call.
  function finishStory(rec) {
    const k = dayKey(), firstToday = !reading.days.includes(k);
    rec.done = true; rec.at = Date.now();
    if (firstToday) reading.days = [...reading.days, k].slice(-400);
    saveReading();
    const { n } = streakInfo();
    showToast(firstToday ? (n > 1 ? `Marked as finished. ${n} days in a row.` : "Marked as finished. Streak started \u2014 come back tomorrow.") : "Marked as finished.");
    renderStreak(); syncReadButtons();
  }
  const recFor = (id) => reading.progress[id] || (reading.progress[id] = { done: false, at: 0, pos: 0 });
  function syncReadButtons() {
    if (!currentBlog) return;
    const rec = recFor(String(blogId(currentBlog)));
    const fin = $("finishBtn");
    fin.textContent = rec.done ? "\u2713 Finished" : "Mark as finished";
    fin.title = rec.done ? "Click to mark as not finished" : "";
    fin.setAttribute("aria-pressed", String(!!rec.done));
  }
  function trackReading() {
    if (!trackOn || !currentBlog || $("articlePage").classList.contains("hidden")) return;
    const rec = recFor(String(blogId(currentBlog)));
    rec.title = plain(currentBlog.title).trim() || "Untitled story"; rec.author = authorName(currentBlog) || "";
    if (moved) { // only after you actually scroll, so opening a story never overwrites where you stopped last time
      rec.pos = readFraction();
      const now = Date.now();
      if (now - lastSaved > 3000) { lastSaved = now; rec.at = now; queueSave(); }
    }
  }
  function beginReading(blog, text) {
    bodyText = text;
    const id = String(blogId(blog)), rec = reading.progress[id];
    reading.marks[id] = (reading.marks[id] || []).filter(([s, e]) => s < e && e <= text.length);
    resumeP = rec && !rec.done ? rec.pos || 0 : 0;
    moved = false; lastSaved = 0;
    syncQuotes(blog); // backfills saved highlight text for marks made before the Library existed
    paintBody();
    syncReadButtons();
    const rb = $("resumeBtn");
    if (resumeP >= 0.05 && resumeP < RESUME_MAX) { rb.textContent = "Resume where you left off"; rb.classList.remove("hidden"); }
    else rb.classList.add("hidden");
    if (jumpTarget) { // arrived from Highlights: scroll to that exact line and flash it
      const i = (reading.marks[id] || []).findIndex(([a, z]) => a === jumpTarget.s && z === jumpTarget.e);
      const m = i >= 0 ? $("articleContent").querySelector(`mark[data-i="${i}"]`) : null;
      if (m) requestAnimationFrame(() => { m.scrollIntoView({ block: "center", behavior: "auto" }); m.classList.add("hl-flash"); setTimeout(() => m.classList.remove("hl-flash"), 1800); });
    } else if (resumeNext && resumeP >= 0.05 && resumeP < RESUME_MAX) { // arrived from Continue reading: go straight to where you stopped
      rb.classList.add("hidden");
      requestAnimationFrame(() => scrollToFraction(resumeP, false));
    }
    jumpTarget = null; resumeNext = false;
    trackOn = true;
  }
  function stopReading() {
    if (!trackOn) return;
    trackReading();
    trackOn = false;
    clearTimeout(saveTimer);
    saveReading();
    hideBar();
  }
  $("resumeBtn").addEventListener("click", () => {
    scrollToFraction(resumeP, true);
    $("resumeBtn").classList.add("hidden");
  });
  $("finishBtn").addEventListener("click", () => {
    if (!currentBlog) return;
    const rec = recFor(String(blogId(currentBlog)));
    if (rec.done) { rec.done = false; saveReading(); showToast("Marked as not finished."); }
    else finishStory(rec); // counts for the streak
    syncReadButtons(); renderStreak();
  });
  const onScrollOrResize = (e) => {
    if (!trackOn) return;
    if (e && e.type === "scroll") moved = true;
    if (!$("hlBar").classList.contains("hidden")) hideBar();
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; trackReading(); });
  };
  window.addEventListener("scroll", onScrollOrResize, { passive: true });
  window.addEventListener("resize", onScrollOrResize);
  window.addEventListener("pagehide", () => { if (trackOn) { trackReading(); saveReading(); } });

  // Marking lines: select text in a story, tap "Mark line". Tap a marked line to remove it.
  const hlBar = $("hlBar");
  function hideBar() { hlBar.classList.add("hidden"); pending = null; activeMark = -1; }
  function placeBar(rect) {
    hlBar.classList.remove("hidden");
    const w = hlBar.offsetWidth, h = hlBar.offsetHeight, touch = window.matchMedia("(pointer: coarse)").matches;
    let top = touch ? rect.bottom + 14 : rect.top - h - 10; // on phones the system menu sits above the selection, so go below it
    if (top < 76) top = rect.bottom + 12;
    top = Math.min(top, window.innerHeight - h - 12);
    hlBar.style.top = `${top}px`;
    hlBar.style.left = `${Math.max(10, Math.min(window.innerWidth - w - 10, rect.left + rect.width / 2 - w / 2))}px`;
  }
  function offsetOf(body, node, off) {
    const r = document.createRange();
    r.selectNodeContents(body); r.setEnd(node, off);
    return r.toString().length;
  }
  function onSelect() {
    if (!trackOn) return;
    const sel = window.getSelection(), body = $("articleContent");
    if (!sel || sel.isCollapsed || !sel.rangeCount) { if (pending) hideBar(); return; }
    const range = sel.getRangeAt(0);
    if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) { if (pending) hideBar(); return; }
    let s = offsetOf(body, range.startContainer, range.startOffset), e = offsetOf(body, range.endContainer, range.endOffset);
    const raw = bodyText.slice(s, e);
    s += raw.length - raw.trimStart().length;
    e = s + raw.trim().length;
    if (e - s < 2) { hideBar(); return; }
    pending = [s, e]; activeMark = -1;
    $("hlAdd").classList.remove("hidden"); $("hlRemove").classList.add("hidden");
    placeBar(range.getBoundingClientRect());
  }
  document.addEventListener("selectionchange", () => { clearTimeout(selTimer); selTimer = setTimeout(onSelect, 180); });
  hlBar.addEventListener("pointerdown", (e) => e.preventDefault()); // keep the text selected while the button is pressed
  $("hlAdd").addEventListener("click", () => {
    if (!pending || !currentBlog) return;
    const id = String(blogId(currentBlog));
    reading.marks[id] = addRange(reading.marks[id] || [], pending[0], pending[1]);
    syncQuotes(currentBlog); saveReading(); scheduleSync();
    window.getSelection().removeAllRanges();
    hideBar(); paintBody(); showToast("Line marked.");
  });
  $("hlRemove").addEventListener("click", () => {
    if (activeMark < 0 || !currentBlog) return;
    const id = String(blogId(currentBlog));
    reading.marks[id].splice(activeMark, 1); syncQuotes(currentBlog); saveReading(); scheduleSync();
    hideBar(); paintBody(); showToast("Mark removed.");
  });
  $("articleContent").addEventListener("click", (e) => {
    const m = e.target.closest("mark.hl"), sel = window.getSelection();
    if (!m || (sel && !sel.isCollapsed)) return;
    activeMark = Number(m.dataset.i); pending = null;
    $("hlAdd").classList.add("hidden"); $("hlRemove").classList.remove("hidden");
    placeBar(m.getBoundingClientRect());
  });
  document.addEventListener("click", (e) => { if (activeMark >= 0 && !e.target.closest("#hlBar, mark.hl")) hideBar(); });

  // Spotlight on story cards (Kokonut UI style): a soft glow follows the pointer.
  $("grid").addEventListener("pointermove", (e) => {
    const c = e.target.closest(".card");
    if (!c) return;
    const r = c.getBoundingClientRect();
    c.style.setProperty("--mx", `${e.clientX - r.left}px`); c.style.setProperty("--my", `${e.clientY - r.top}px`);
  });

  // ---- Library: Continue reading (automatic position), Highlights (marked lines saved with their text), Finished ----
  let libTab = "continue", fromLibrary = false, resumeNext = false, jumpTarget = null;
  function syncQuotes(blog) { // keeps a saved copy of each marked line (text, title, author) so Highlights still works if the story changes
    const id = String(blogId(blog)), old = reading.hl.filter(h => h.id === id);
    const title = plain(blog.title).trim() || "Untitled story", author = authorName(blog) || "";
    const fresh = (reading.marks[id] || []).map(([s, e]) => {
      const prev = old.find(h => h.s === s && h.e === e);
      return prev ? { ...prev, title, author } : { id, s, e, quote: bodyText.slice(s, e).slice(0, 700), at: Date.now(), title, author };
    });
    old.forEach(h => { if (h.sid && !fresh.some(f => f.s === h.s && f.e === h.e)) reading.del.push(h.sid); });
    reading.hl = reading.hl.filter(h => h.id !== id).concat(fresh);
  }
  function scrollToFraction(f, smooth) {
    const r = $("articleContent").getBoundingClientRect();
    window.scrollTo({ top: Math.max(0, window.scrollY + r.top + f * r.height - window.innerHeight * 0.65), behavior: smooth && !calmMotion() ? "smooth" : "auto" });
  }
  function dayLabel(ts) {
    if (!ts) return "";
    const d = new Date(ts), t = new Date();
    const diff = Math.round((new Date(t.getFullYear(), t.getMonth(), t.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
    return diff === 0 ? "today" : diff === 1 ? "yesterday" : d.toLocaleDateString("en", { month: "short", day: "numeric" });
  }
  // navigator.clipboard only exists on localhost or HTTPS, so on a LAN address (http://192.168...) fall back to the older way
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
    const box = document.createElement("textarea");
    box.value = text; box.setAttribute("readonly", ""); box.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    document.body.appendChild(box); box.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch {}
    box.remove();
    return ok;
  }
  function showLibrary({ navigate = true } = {}) {
    stopReading();
    document.body.classList.add("stories-page");
    if (navigate && location.hash !== "#library") { try { history.pushState({ journalPage: "library" }, "", "#library"); } catch {} }
    $("latest-stories").hidden = true;
    $("articlePage").classList.add("hidden");
    $("editorPanel").classList.add("hidden");
    setWriting(false);
    $("libraryPage").hidden = false;
    renderLibrary();
    window.scrollTo({ top: 0, behavior: "auto" });
  }
  function renderLibrary() {
    renderStreak();
    $("libStreak").innerHTML = $("streakChip").innerHTML; $("libStreak").hidden = $("streakChip").hidden;
    const recs = Object.entries(reading.progress).map(([id, r]) => ({ id, ...r })).filter(r => r.title);
    const cont = recs.filter(r => !r.done && r.pos >= 0.05 && r.pos < RESUME_MAX).sort((a, b) => b.at - a.at);
    const done = recs.filter(r => r.done).sort((a, b) => b.at - a.at);
    const hl = reading.hl.slice().sort((a, b) => b.at - a.at);
    const counts = { continue: cont.length, highlights: hl.length, finished: done.length };
    document.querySelectorAll("#libTabs .chip").forEach(btn => {
      btn.setAttribute("aria-pressed", String(btn.dataset.tab === libTab));
      btn.querySelector("b").textContent = counts[btn.dataset.tab];
    });
    const title = (r) => `<h3><button type="button" data-act="open" data-id="${esc(r.id)}">${bidi(esc(r.title))}</button></h3>`;
    const by = (r) => r.author ? `by ${esc(r.author)} \u00b7 ` : "";
    let html = "";
    if (libTab === "continue") {
      html = cont.map(r => `<article class="lib-item">${title(r)}<p class="lib-meta">${by(r)}left off ${dayLabel(r.at)}</p><div class="lib-actions"><button class="app-btn sm" type="button" data-act="continue" data-id="${esc(r.id)}">Continue reading</button></div></article>`).join("") || `<p class="none">Stories you stop partway through wait here, right where you left off.</p><button class="app-btn sm" type="button" data-act="browse">Browse stories</button>`;
    } else if (libTab === "highlights") {
      const groups = [];
      hl.forEach(h => { let g = groups.find(x => x.id === h.id); if (!g) groups.push(g = { id: h.id, title: h.title, author: h.author, items: [] }); g.items.push(h); });
      html = groups.map(g => `<section class="lib-item">${title(g)}<p class="lib-meta">${by(g)}${g.items.length} ${g.items.length === 1 ? "highlight" : "highlights"}</p>${g.items.map(h => `<div class="lib-hl"><blockquote class="lib-quote">${bidi(esc(h.quote))}</blockquote><div class="lib-actions"><button class="app-btn secondary sm" type="button" data-act="jump" data-id="${esc(h.id)}" data-s="${h.s}" data-e="${h.e}">Open in story</button><button class="app-btn secondary sm" type="button" data-act="copy" data-id="${esc(h.id)}" data-s="${h.s}" data-e="${h.e}">Copy</button><button class="app-btn secondary sm" type="button" data-act="remove" data-id="${esc(h.id)}" data-s="${h.s}" data-e="${h.e}">Remove</button></div></div>`).join("")}</section>`).join("")
        || `<p class="none">No highlights yet. Select any line in a story and tap \u201cMark line\u201d. It will be saved here.</p>`;
    } else {
      html = done.map(r => `<article class="lib-item">${title(r)}<p class="lib-meta">${by(r)}finished ${dayLabel(r.at)}</p><div class="lib-actions"><button class="app-btn secondary sm" type="button" data-act="open" data-id="${esc(r.id)}">Read again</button></div></article>`).join("")
        || `<p class="none">Stories you finish will be listed here.</p>`;
    }
    $("libBody").innerHTML = html;
  }
  document.querySelectorAll("#libTabs .chip").forEach(btn => btn.addEventListener("click", () => { libTab = btn.dataset.tab; renderLibrary(); }));
  $("libBack").addEventListener("click", showHome);
  $("navLibrary").addEventListener("click", () => showLibrary());
  $("libBody").addEventListener("click", async (e) => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const act = b.dataset.act, id = b.dataset.id, s = Number(b.dataset.s), en = Number(b.dataset.e);
    if (act === "browse") { goTopic("All"); return; }
    if (act === "open" || act === "continue" || act === "jump") {
      fromLibrary = true; resumeNext = act === "continue"; jumpTarget = act === "jump" ? { s, e: en } : null;
      openArticle(id);
      return;
    }
    const h = reading.hl.find(x => x.id === id && x.s === s && x.e === en);
    if (act === "copy" && h) {
      showToast((await copyText(h.quote)) ? "Copied." : "Could not copy.");
    } else if (act === "remove") {
      if (h && h.sid) reading.del.push(h.sid);
      reading.marks[id] = (reading.marks[id] || []).filter(([a, z]) => !(a === s && z === en));
      reading.hl = reading.hl.filter(x => !(x.id === id && x.s === s && x.e === en));
      saveReading(); scheduleSync(); renderLibrary(); showToast("Highlight removed.");
    }
  });

  // ---- Highlight sync: what you see always comes from this device first; the server copy follows you across devices. ----
  // If the server has no /me/highlights route (or you are signed out) everything simply stays local.
  let hlSync = true, hlBusy = false, hlTimer = 0;
  const hlKey = (id, s, e) => `${id}:${s}:${e}`;
  function addRange(list, s, e) { // adds [s, e] to a sorted list of ranges, merging anything it overlaps or touches
    const next = [];
    list.forEach(([a, b]) => { if (b < s || a > e) next.push([a, b]); else { s = Math.min(s, a); e = Math.max(e, b); } });
    next.push([s, e]);
    return next.sort((x, y) => x[0] - y[0]);
  }
  function scheduleSync() { clearTimeout(hlTimer); hlTimer = setTimeout(syncHighlights, 800); }
  async function syncHighlights() {
    if (!token || !currentUser || !hlSync || hlBusy) return;
    hlBusy = true;
    try {
      for (const sid of [...reading.del]) { // 1) removals made here (even while offline)
        try { await api(`/me/highlights/${sid}`, { method: "DELETE" }); } catch (e) { if (e.status !== 404) throw e; }
        reading.del = reading.del.filter(x => x !== sid);
      }
      const remote = await api("/me/highlights"); // 2) bring in what other devices saved
      const known = new Map(reading.hl.map(h => [hlKey(h.id, h.s, h.e), h]));
      for (const r of remote) {
        const id = String(r.blog_id), local = known.get(hlKey(id, r.start, r.end));
        if (local) { local.sid = r.id; continue; }
        reading.hl.push({ id, s: r.start, e: r.end, quote: r.quote, at: Date.parse(r.created_at) || Date.now(), title: r.title || "Untitled story", author: r.author || "", sid: r.id });
        reading.marks[id] = addRange(reading.marks[id] || [], r.start, r.end);
      }
      for (const h of reading.hl.filter(x => !x.sid)) { // 3) send what only exists here
        try {
          const made = await api("/me/highlights", { method: "POST", body: JSON.stringify({ blog_id: Number(h.id), start: h.s, end: h.e, quote: h.quote }) });
          h.sid = made.id;
        } catch (e) { if (![404, 422].includes(e.status)) throw e; } // story deleted or invalid: keep it on this device only
      }
      saveReading();
      if (!$("libraryPage").hidden) renderLibrary();
    } catch (e) {
      if (e.status === 404 || e.status === 405) hlSync = false; // the server has no highlight routes yet
    } finally { hlBusy = false; }
  }
  window.addEventListener("online", scheduleSync);

  // ---- Cover image: choose, preview, and upload when you publish ----
  const COVER_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"], COVER_MAX = 5 * 1024 * 1024;
  let coverFile = null, coverUrl = "", coverRemoved = false, coverPreviewUrl = "";
  // The API returns covers as "/uploads/covers/xyz.webp", a path on the API server. Pages need the full address.
  const assetUrl = (src) => (typeof src === "string" && src.startsWith("/") ? API_BASE + src : src);
  function paintCover() {
    const src = coverFile ? coverPreviewUrl : coverUrl && !coverRemoved ? assetUrl(coverUrl) : "";
    $("coverPreview").hidden = !src; $("coverPick").hidden = !!src;
    if (src) $("coverPreviewImg").src = src; else $("coverPreviewImg").removeAttribute("src");
  }
  function dropPreview() { if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl); coverPreviewUrl = ""; }
  function resetCover() { dropPreview(); coverFile = null; coverUrl = ""; coverRemoved = false; $("coverFile").value = ""; paintCover(); }
  function loadCoverForEdit(blog) { resetCover(); coverUrl = blog.cover_image || ""; paintCover(); }
  function chooseCover(file) {
    if (!file) return;
    if (!COVER_TYPES.includes(file.type)) return showToast("Please choose a JPG, PNG, WebP or GIF image.");
    if (file.size > COVER_MAX) return showToast("That image is over 5 MB. Please choose a smaller one.");
    dropPreview(); coverFile = file; coverPreviewUrl = URL.createObjectURL(file); coverRemoved = false; paintCover();
  }
  function removeCover() { dropPreview(); coverFile = null; $("coverFile").value = ""; if (coverUrl) coverRemoved = true; paintCover(); }
  $("coverPick").addEventListener("click", () => $("coverFile").click());
  $("coverChange").addEventListener("click", () => $("coverFile").click());
  $("coverFile").addEventListener("change", (e) => chooseCover(e.target.files && e.target.files[0]));
  $("coverRemove").addEventListener("click", removeCover);
  ["dragenter", "dragover"].forEach(t => $("editorCover").addEventListener(t, (e) => { e.preventDefault(); $("editorCover").classList.add("is-over"); }));
  ["dragleave", "drop"].forEach(t => $("editorCover").addEventListener(t, () => $("editorCover").classList.remove("is-over")));
  $("editorCover").addEventListener("drop", (e) => { e.preventDefault(); chooseCover(e.dataTransfer && e.dataTransfer.files[0]); });

  // Event bindings
  $("navLatest").addEventListener("click", async () => { showStories(); await refreshBlogs(); });
  $("navWrite").addEventListener("click", async () => { if (!$("latest-stories").hidden) { /* already on stories screen */ } else { showStories(); await refreshBlogs(); } openEditor(); });
  $("authNavButton").addEventListener("click", () => token && currentUser ? showToast(`Signed in as ${currentUser.username}`) : openAuth("login"));
  $("signOutButton").addEventListener("click", () => {
    clearSession(); updateNav(); showToast("You have signed out.");
    if (!$("articlePage").classList.contains("hidden") || !$("editorPanel").classList.contains("hidden")) { showStories({ query: searchTerm }); if (!blogs.length) refreshBlogs(); }
  });
  $("homeLogo").addEventListener("click", showHome);
  document.querySelectorAll("[data-topic]").forEach(row => row.addEventListener("click", () => goTopic(row.getAttribute("data-topic"))));
  window.addEventListener("popstate", () => {
    const storyHash = location.hash.match(/^#story-(.+)$/);
    if (storyHash) { showStories({ query: searchTerm, navigate: false }); openArticle(storyHash[1]); return; }
    if (location.hash === "#library") { showLibrary({ navigate: false }); return; }
    if (location.hash === "#stories") { showStories({ query: searchTerm, navigate: false }); if (!blogs.length) refreshBlogs(); }
    else showHome({ navigate: false });
  });
  document.querySelectorAll("[data-go]").forEach(el => el.addEventListener("click", async () => { showStories(); await refreshBlogs(); }));
  $("sf").addEventListener("submit", async e => {
    e.preventDefault();
    showStories({ query: $("q").value });
    await refreshBlogs();
  });
  $("blogSearch").addEventListener("submit", async e => { e.preventDefault(); searchTerm = $("blogQuery").value.trim(); await refreshBlogs(); });
  $("grid").addEventListener("click", e => {
    const button = e.target.closest("[data-open-blog]");
    if (button) openArticle(button.getAttribute("data-open-blog"));
  });
  $("grid").addEventListener("error", e => { if (e.target.tagName === "IMG") { const m = e.target.closest(".media"); if (m) { m.classList.add("media--empty"); m.innerHTML = COVER_ICON; } } }, true);
  [$("chips"), $("railTopics")].forEach(box => box.addEventListener("click", e => {
    const button = e.target.closest("[data-filter]");
    if (!button) return;
    activeFilter = button.getAttribute("data-filter");
    refreshBlogs();
  }));
  $("backToHome").addEventListener("click", () => showHome());
  $("writersList").addEventListener("click", e => {
    const b = e.target.closest("[data-writer]");
    if (!b) return;
    searchTerm = b.getAttribute("data-writer"); $("blogQuery").value = searchTerm; activeFilter = "All";
    refreshBlogs();
  });
  $("editorForm").addEventListener("submit", publishStory);
  $("editorContent").addEventListener("input", e => {
    const words = e.target.value.trim() ? e.target.value.trim().split(/\s+/).length : 0;
    $("wordCount").textContent = `${words} words`;
  });
  $("cancelEditor").addEventListener("click", () => { editingId = null; setEditorMode(false); $("editorForm").reset(); $("editorPanel").classList.add("hidden"); setWriting(false); });
  $("feedEnd").addEventListener("click", (e) => { if (e.target.closest("#feedRetry")) { feedError = false; loadMore(); } });
  if ("IntersectionObserver" in window) {
    new IntersectionObserver((entries) => { if (entries.some(en => en.isIntersecting)) maybeLoadMore(); }, { rootMargin: "700px 0px" }).observe($("feedSentinel"));
  } else {
    window.addEventListener("scroll", maybeLoadMore, { passive: true });
  }
  $("backToStories").addEventListener("click", async () => {
    if (fromLibrary) { fromLibrary = false; showLibrary(); return; } // back goes to the Library if that is where you came from
    if (/^#story-/.test(location.hash)) { try { history.pushState({ journalPage: "stories" }, "", "#stories"); } catch {} }
    showStories({ query: searchTerm }); if (!blogs.length) await refreshBlogs(); // keep the loaded feed and your place in it
  });
  $("commentForm").addEventListener("submit", postComment);
  $("likeButton").addEventListener("click", toggleLike);
  $("followButton").addEventListener("click", toggleFollow);
  $("editButton").addEventListener("click", openEditStory);
  $("deleteButton").addEventListener("click", deleteStory);
  $("closeAuth").addEventListener("click", () => { pendingWrite = false; closeAuth(); });
  $("authModal").addEventListener("click", e => { if (e.target === $("authModal")) closeAuth(); });
  $("switchAuth").addEventListener("click", () => { authMode = authMode === "login" ? "register" : "login"; updateAuthForm(); });
  $("authForm").addEventListener("submit", submitAuth);
  // Menu drawer: used on every page (the header collapses into it on phones).
  const sideNav = $("sideNav"), sideBackdrop = $("sideBackdrop"), sideMenu = document.querySelector(".menu-btn");
  async function goTopic(category) { activeFilter = category; showStories(); await refreshBlogs(); }
  function setSide(open) {
    const wasOpen = sideNav.classList.contains("open");
    sideNav.classList.toggle("open", open);
    sideNav.setAttribute("aria-hidden", String(!open));
    sideBackdrop.hidden = !open;
    sideMenu.setAttribute("aria-expanded", String(open));
    if (!open) { if (wasOpen) sideMenu.focus(); return; }
    $("sideAuth").textContent = currentUser ? "Sign out" : "Sign in";
    const box = $("sideTopics");
    box.innerHTML = "";
    const onStories = document.body.classList.contains("stories-page");
    ["All", ...CATEGORIES].forEach((name) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = name;
      b.setAttribute("aria-pressed", String(onStories && activeFilter === name));
      b.addEventListener("click", () => { setSide(false); goTopic(name); });
      box.appendChild(b);
    });
    sideNav.querySelector(".side-close").focus();
  }
  sideMenu.addEventListener("click", () => setSide(true));
  sideBackdrop.addEventListener("click", () => setSide(false));
  sideNav.querySelector(".side-close").addEventListener("click", () => setSide(false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && sideNav.classList.contains("open")) setSide(false); });
  sideNav.querySelectorAll("[data-side]").forEach((btn) => btn.addEventListener("click", () => {
    const act = btn.getAttribute("data-side");
    setSide(false);
    if (act === "home") $("homeLogo").click();
    else if (act === "write") $("navWrite").click();
    else if (act === "theme") $("theme").click();
    else if (act === "auth") $(currentUser ? "signOutButton" : "authNavButton").click();
    else if (act === "all") goTopic("All");
    else if (act === "library") showLibrary();
  }));

  // Theme: use the saved choice, else follow the system, so the stories page and home page always agree.
  (function initTheme() {
    const root = document.documentElement;
    if (root.getAttribute("data-theme")) return;
    const saved = store.get("journal_theme");
    const dark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    root.setAttribute("data-theme", saved === "light" || saved === "dark" ? saved : (dark ? "dark" : "light"));
  })();
  $("theme").addEventListener("click", (e) => {
    const root = document.documentElement;
    const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const current = root.getAttribute("data-theme") || (systemDark ? "dark" : "light");
    const next = current === "dark" ? "light" : "dark";
    root.setAttribute("data-theme", next);
    store.set("journal_theme", next);
    if (e.detail) $("theme").blur(); // drop the focus ring after a mouse click, keep it for keyboard users
  });

  // Lamp: a pendant light that is the theme switch. Drag the cord down, tap it, or press Enter.
  (function initLamp() {
    const lamp = $("theme"), body = lamp.querySelector(".lamp-body");
    const line = lamp.querySelector(".lamp-cord"), hit = lamp.querySelector(".lamp-hit"), handle = lamp.querySelector(".lamp-handle");
    const REST = 104, MAX = 16, HEIGHT = 120; // SVG units
    const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let pull = 0, raf = 0, startY = null, dragged = false;
    const draw = (p) => {
      pull = p;
      line.setAttribute("y2", REST + p); hit.setAttribute("y2", REST + p); handle.setAttribute("y", REST + p);
      body.setAttribute("transform", `rotate(${(p * 0.2).toFixed(2)} 30 0)`); // the whole lamp swings a little
    };
    function spring(from, kick) { // cord snaps back with a bounce
      cancelAnimationFrame(raf);
      if (calm()) { draw(0); return; }
      let x = from, v = kick, last = performance.now();
      const step = (now) => {
        const dt = Math.min(0.032, (now - last) / 1000); last = now;
        v += (-200 * x - 9 * v) * dt; x += v * dt;
        if (Math.abs(x) < 0.12 && Math.abs(v) < 1) { draw(0); return; }
        draw(Math.max(-5, x));
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    }
    lamp.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      startY = e.clientY; dragged = false; cancelAnimationFrame(raf);
      try { lamp.setPointerCapture(e.pointerId); } catch {}
    });
    lamp.addEventListener("pointermove", (e) => {
      if (startY === null) return;
      const dy = Math.max(0, (e.clientY - startY) * (HEIGHT / lamp.getBoundingClientRect().height));
      if (dy > 2) dragged = true;
      draw(MAX * (1 - Math.exp(-dy / MAX))); // the cord resists the further you pull
    });
    const release = () => { if (startY === null) return; startY = null; spring(pull, 0); };
    lamp.addEventListener("pointerup", release);
    lamp.addEventListener("pointercancel", release);
    // The click (mouse, touch or keyboard) switches the theme; a plain tap or key press gets a short tug.
    lamp.addEventListener("click", () => { const wasDrag = dragged; dragged = false; if (!wasDrag) spring(0, 130); });
    const sync = () => lamp.setAttribute("aria-checked", String(document.documentElement.getAttribute("data-theme") === "dark"));
    new MutationObserver(sync).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    sync();
  })();

  // Site footer: reuses the existing nav buttons so no navigation logic is duplicated.
  function initSiteFooter() {
    const footer = document.querySelector(".site-footer");
    if (!footer) return;
    const targets = { latest: "navLatest", write: "navWrite", signin: "authNavButton", signout: "signOutButton" };
    footer.addEventListener("click", (e) => {
      const el = e.target.closest("[data-footer-action]");
      const target = el && $(targets[el.dataset.footerAction]);
      if (target) target.click();
    });

    // Show Sign in or Sign out to match the header (follows the header's hidden class).
    const header = $("signOutButton");
    const syncAccount = () => {
      const signedIn = !header.classList.contains("hidden");
      footer.querySelectorAll('[data-footer-when="in"]').forEach(el => { el.hidden = !signedIn; });
      footer.querySelectorAll('[data-footer-when="out"]').forEach(el => { el.hidden = signedIn; });
    };
    syncAccount();
    new MutationObserver(syncAccount).observe(header, { attributes: true, attributeFilter: ["class"] });

    // Back to top
    $("sfTop").addEventListener("click", () => {
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: 0, behavior: calm ? "auto" : "smooth" });
      $("homeLogo").focus({ preventScroll: true });
    });
  }
  initSiteFooter();

  // ---- Home: a quiet preview of the latest stories (one lead story, then a short grid) ----
  async function loadHomeLatest() {
    const section = $("homeLatest"), box = $("homeFeed");
    if (!section || !box) return;
    const renderFloat = (items) => {
      const stage = $("floatCards");
      if (!stage) return;
      stage.innerHTML = items.slice(0, 3).map((blog, i) => {
        const id = Number(blogId(blog));
        const title = bidi(esc(plain(blog.title).trim() || "Untitled story"));
        const author = authorName(blog) || "Journal member";
        const cat = esc(categoryOf(blog));
        const minutes = Math.max(1, Math.ceil(storyText(blog).trim().split(/\s+/).filter(Boolean).length / 220));
        return `<button type="button" class="fcard fcard--${i + 1}" data-cat="${cat}" data-open-blog="${id}"><span class="fcard-chip"><i></i>${cat}</span><span class="fcard-title">${title}</span><span class="fcard-meta"><span class="fcard-av" aria-hidden="true">${esc(author.charAt(0).toUpperCase())}</span><span>${esc(author)}</span><span class="fcard-dot">\u00b7</span><span>${minutes} min read</span></span></button>`;
      }).join("");
    };
    try {
      const data = await api("/blogs?limit=7");
      const list = (Array.isArray(data) ? data : []).slice(0, 7);
      renderFloat(list);
      if (!list.length) { section.hidden = true; return; }
      const story = (blog, lead) => {
        const id = Number(blogId(blog));
        const rawTitle = plain(blog.title).trim();
        const title = bidi(esc(rawTitle || "Untitled story"));
        const body = withoutTitle(plain(storyText(blog)), rawTitle).replace(/\s+/g, " ");
        const max = 170;
        const excerpt = bidi(esc(body.length > max ? body.slice(0, max).replace(/\s+\S*$/, "") + "\u2026" : body));
        const authorRaw = authorName(blog);
        const minutes = Math.max(1, Math.ceil(storyText(blog).trim().split(/\s+/).filter(Boolean).length / 220));
        const d = new Date(blog.created_at || blog.published_at || blog.date || "");
        const when = isNaN(d) ? "" : d.toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });
        const src = blog.image_url || blog.cover_image || blog.image || blog.thumbnail || "";
        const media = src ? `<div class="story-media"><img src="${esc(assetUrl(src))}" alt="" loading="lazy" decoding="async"></div>` : "";
        const by = `<span class="by-name">${authorRaw ? esc(authorRaw) : "Journal member"}</span>${when ? ` <span class="by-sep">\u00b7</span> <span class="by-date">${when}</span>` : ""}`;
        return `<article class="story${src ? " has-media" : ""}">
          <div class="story-body">
            <p class="story-meta"><span class="story-cat" data-cat="${esc(categoryOf(blog))}">${esc(categoryOf(blog))}</span><span>${minutes} min read</span></p>
            <h3><button class="lnk" type="button" data-open-blog="${id}">${title}</button></h3>
            ${excerpt ? `<p class="story-excerpt">${excerpt}</p>` : ""}
            <p class="story-by">${by}</p>
          </div>${media}
        </article>`;
      };
      const rest = list.slice(1);
      box.innerHTML = story(list[0], true) + (rest.length ? `<div class="story-grid">${rest.map(b => story(b, false)).join("")}</div>` : "");
      section.hidden = false;
    } catch (error) {
      section.hidden = true; // no connection: the home page still works without the preview
    }
  }
  $("homeFeed").addEventListener("click", (e) => {
    const button = e.target.closest("[data-open-blog]");
    if (!button) return;
    showStories({ query: searchTerm, navigate: false });
    openArticle(button.getAttribute("data-open-blog"));
  });
  if ($("floatCards")) $("floatCards").addEventListener("click", (e) => {
    const button = e.target.closest("[data-open-blog]");
    if (!button) return;
    showStories({ query: searchTerm, navigate: false });
    openArticle(button.getAttribute("data-open-blog"));
  });
  $("homeFeed").addEventListener("error", (e) => { if (e.target.tagName === "IMG") { const m = e.target.closest(".story-media"); if (m) { m.closest(".story").classList.remove("has-media"); m.remove(); } } }, true);
  $("homeWrite").addEventListener("click", () => $("navWrite").click());
  if ($("homeAll")) $("homeAll").addEventListener("click", () => $("navLatest").click());
  // Masthead dateline above the home headline, e.g. "Saturday, 19 December 2026"
  try {
    const dl = $("dateline");
    if (dl) dl.textContent = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date());
  } catch {}

  // Initial session restoration. Blog content is fetched only when the stories
  // section is opened, so the artwork-led homepage stays exactly as designed.
  loadReading();
  updateAuthForm();
  const initialStory = location.hash.match(/^#story-(.+)$/);
  if (location.hash === "#library") showLibrary({ navigate: false });
  else if (location.hash === "#stories" || initialStory) showStories({ navigate: false });
  if (!initialStory && location.hash !== "#stories" && location.hash !== "#library") loadHomeLatest();
  loadMe().then(() => { if (initialStory) openArticle(initialStory[1]); else if (location.hash === "#stories") refreshBlogs(); });
})();
