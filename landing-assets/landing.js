// Landing page: theme switch, phone menu, the six examples (live plots over a picture, wide screens only) and the full LaTeX export.
(() => {
  const THEME_KEY = "mergen-theme-preference";
  const DARK_QUERY = "(prefers-color-scheme: dark)";
  const READY_LIMIT_MS = 20000;
  // Only the plots: with its toolbar and footer, the frame was mistaken for the app itself. The controls of the
  // panes go too, because the examples are read-only. scripts/refresh-landing-assets.mjs hides the same ones.
  const PLOTS_ONLY_CSS = ".topbar, .footer-bar, .ph .ptc, .ph-link, .ph-samples, .ph-settings, .ph-close, .ph-source-group, .smith-range, .smith-step { display: none !important; }";
  const CHANGING_EVENTS = ["pointerdown", "mousedown", "touchstart", "click", "dblclick", "auxclick", "contextmenu", "keydown", "paste"];
  const root = document.documentElement;
  root.classList.remove("no-js");

  const systemDark = window.matchMedia(DARK_QUERY);
  const wide = window.matchMedia("(min-width: 1024px)");
  const chosenTheme = () => root.dataset.theme === "light" || root.dataset.theme === "dark" ? root.dataset.theme : null;
  const effectiveTheme = () => chosenTheme() ?? (systemDark.matches ? "dark" : "light");

  function start() {
    const themeSwitch = document.querySelector("[data-theme-switch]");
    const menu = document.querySelector("[data-menu]");
    const nav = document.getElementById("site-nav");
    const stage = document.querySelector("[data-stage]");
    const tabs = Array.from(document.querySelectorAll("[data-demo-tab]"));
    const darkSources = Array.from(document.querySelectorAll("picture source")).filter((source) => source.media.includes(DARK_QUERY));
    const darkMedia = darkSources.map((source) => source.media);

    // A file dropped here would replace the page, or open inside an example. Refuse it and say where it belongs.
    const dropNote = document.querySelector("[data-drop-note]");
    function refuseFiles(target) {
      for (const type of ["dragenter", "dragover", "drop"]) {
        target.addEventListener(type, (event) => {
          if (!event.dataTransfer?.types.includes("Files")) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          event.dataTransfer.dropEffect = "none";
          dropNote.hidden = false;
        }, true);
      }
    }
    refuseFiles(window);
    document.querySelector("[data-drop-close]").addEventListener("click", () => { dropNote.hidden = true; });

    let active = tabs.find((tab) => tab.getAttribute("aria-selected") === "true") ?? tabs[0];
    let live = false;
    let iframe = null;
    let timer = 0;

    function removeFrame() {
      window.clearTimeout(timer);
      iframe?.remove();
      iframe = null;
      stage.classList.remove("is-live");
    }
    function placeFrame() {
      if (!iframe) return;
      const box = document.querySelector(".demo-panel:not([hidden]) .poster").getBoundingClientRect();
      const origin = stage.getBoundingClientRect();
      Object.assign(iframe.style, { left: `${box.left - origin.left}px`, top: `${box.top - origin.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    }
    // Same-origin frame. From file:// its document cannot be read: then the picture simply stays.
    function prepare(frame) {
      const page = frame.contentDocument;
      if (!page?.head || page.URL === "about:blank" || page.querySelector("[data-landing]")) return;
      const style = page.createElement("style");
      style.dataset.landing = "";
      style.textContent = PLOTS_ONLY_CSS;
      page.head.append(style);
      // Pointing reads a value; nothing a visitor does can change the example, as there is no visible way back.
      for (const type of CHANGING_EVENTS) frame.contentWindow.addEventListener(type, (event) => event.stopImmediatePropagation(), true);
      refuseFiles(frame.contentWindow);
      // The wheel scrolls this page, as it does over everything else here; the app would zoom the plot.
      frame.contentWindow.addEventListener("wheel", (event) => {
        event.stopImmediatePropagation();
        if (event.ctrlKey) return;
        event.preventDefault();
        window.scrollBy(event.deltaX, event.deltaY * (event.deltaMode === 1 ? 32 : 1));
      }, { capture: true, passive: false });
    }
    function loadFrame() {
      removeFrame();
      if (!live || !wide.matches) return;
      const tab = active;
      const frame = document.createElement("iframe");
      frame.title = `Live example: ${tab.querySelector(".demo-name").firstChild.textContent.trim()}`;
      frame.src = `app.html?demo=${encodeURIComponent(tab.dataset.demoTab)}&embed=1`;
      // Keyboard users reach the example through its link instead of tabbing through every control in the plots.
      frame.tabIndex = -1;
      iframe = frame;
      stage.append(frame);
      placeFrame();
      const deadline = Date.now() + READY_LIMIT_MS;
      const check = () => {
        if (iframe !== frame) return;
        try {
          prepare(frame);
          if (frame.contentDocument.querySelectorAll(tab.dataset.ready).length >= Number(tab.dataset.readyCount)) {
            // One more moment to paint. The bars are hidden from the start, so the plots already have their size.
            timer = window.setTimeout(() => stage.classList.add("is-live"), 60);
            return;
          }
        } catch { removeFrame(); return; }
        if (Date.now() < deadline) timer = window.setTimeout(check, 50); else removeFrame();
      };
      check();
    }

    function selectDemo(tab, delay) {
      if (tab === active) return;
      active = tab;
      for (const other of tabs) {
        const selected = other === active;
        other.setAttribute("aria-selected", String(selected));
        other.tabIndex = selected ? 0 : -1;
        document.getElementById(other.getAttribute("aria-controls")).hidden = !selected;
      }
      // Arrow keys step through the examples: load only the one they stop on.
      removeFrame();
      timer = window.setTimeout(loadFrame, delay);
    }
    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => selectDemo(tab, 0));
      tab.addEventListener("keydown", (event) => {
        const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        tabs[next].focus();
        selectDemo(tabs[next], 200);
      });
    });

    // The app is large, so it loads after this page is complete, and not for a visitor who asked to save data.
    const goLive = () => { live = navigator.connection?.saveData !== true; loadFrame(); };
    if (document.readyState === "complete") goLive(); else window.addEventListener("load", goLive, { once: true });
    wide.addEventListener("change", loadFrame);
    window.addEventListener("resize", placeFrame);

    // The pictures follow the system theme by themselves; a chosen theme overrides their media queries.
    function applyTheme() {
      const chosen = chosenTheme();
      darkSources.forEach((source, index) => {
        const media = darkMedia[index];
        source.media = chosen === null ? media : media.replace(DARK_QUERY, chosen === "dark" ? "(min-width: 0px)" : "(max-width: 0px)");
      });
      const other = effectiveTheme() === "dark" ? "Light" : "Dark";
      themeSwitch.textContent = other;
      themeSwitch.setAttribute("aria-label", `${other} theme`);
    }
    applyTheme();
    systemDark.addEventListener("change", applyTheme);
    themeSwitch.addEventListener("click", () => {
      const next = effectiveTheme() === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try { localStorage.setItem(THEME_KEY, next); } catch { /* storage unavailable: the choice lasts for this page */ }
      applyTheme();
      loadFrame();
    });

    function setMenu(open) {
      nav.classList.toggle("is-open", open);
      menu.setAttribute("aria-expanded", String(open));
    }
    menu.addEventListener("click", () => setMenu(!nav.classList.contains("is-open")));
    nav.addEventListener("click", (event) => { if (event.target.closest("a")) setMenu(false); });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") dropNote.hidden = true;
      if (event.key === "Escape" && nav.classList.contains("is-open")) { setMenu(false); menu.focus(); }
    });

    // Load the full Copy as LaTeX output into the scrollable code box.
    // On file:// or without JS, the inline fallback inside <pre class="tex"> stays visible.
    const tex = document.querySelector("[data-tex]");
    if (tex) {
      fetch(tex.dataset.tex)
        .then((response) => response.ok ? response.text() : Promise.reject(new Error(String(response.status))))
        .then((text) => { tex.textContent = text.replace(/\s+$/, ""); })
        .catch(() => { /* keep the inline LaTeX fallback */ });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
