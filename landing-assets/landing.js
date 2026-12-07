// Landing page: theme switch, the live app frame with 6-demo switcher (wide screens only) and the shortened LaTeX export.
(() => {
  const THEME_KEY = "mergen-theme-preference";
  const DEFAULT_DEMO = "vna";
  const root = document.documentElement;
  root.classList.remove("no-js");

  const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
  const wide = window.matchMedia("(min-width: 1024px)");
  const effectiveTheme = () => root.dataset.theme === "light" || root.dataset.theme === "dark" ? root.dataset.theme : (systemDark.matches ? "dark" : "light");
  const store = (theme) => { try { localStorage.setItem(THEME_KEY, theme); } catch { /* storage unavailable: the frame follows the system */ } };
  const embedUrl = (demo) => demo === DEFAULT_DEMO ? "app.html?demo=1&embed=1" : `app.html?demo=${encodeURIComponent(demo)}&embed=1`;

  function start() {
    const themeSwitch = document.querySelector("[data-theme-switch]");
    const frame = document.querySelector("[data-live-frame]");
    const tabs = Array.from(document.querySelectorAll("[data-demo-tab]"));
    const openLink = document.querySelector("[data-live-open]");
    const caption = document.querySelector("[data-live-caption]");

    let activeDemo = DEFAULT_DEMO;
    let iframe = null;

    function syncControls() {
      for (const tab of tabs) {
        const selected = tab.dataset.demoTab === activeDemo;
        tab.setAttribute("aria-selected", selected ? "true" : "false");
        tab.tabIndex = selected ? 0 : -1;
        if (selected && caption && tab.dataset.demoHint) {
          caption.textContent = tab.dataset.demoHint;
        }
      }
      if (openLink) openLink.href = `app.html?demo=${encodeURIComponent(activeDemo)}`;
    }

    // The live frame: the real app running the selected demo. Its theme is the landing theme, passed through the
    // app's own stored preference (same origin). Narrow screens keep only the poster.
    function insertFrame() {
      if (!frame || iframe || !wide.matches) return;
      store(effectiveTheme());
      frame.classList.remove("is-loaded");
      iframe = document.createElement("iframe");
      iframe.title = "Mergen Scope demo";
      iframe.src = embedUrl(activeDemo);
      iframe.addEventListener("load", () => frame.classList.add("is-loaded"), { once: true });
      frame.append(iframe);
    }
    function removeFrame() {
      iframe?.remove();
      iframe = null;
      frame?.classList.remove("is-loaded");
    }
    function selectDemo(demo) {
      if (!demo || demo === activeDemo) return;
      activeDemo = demo;
      syncControls();
      if (iframe) {
        removeFrame();
        insertFrame();
      }
    }

    for (let i = 0; i < tabs.length; i += 1) {
      const tab = tabs[i];
      tab.addEventListener("click", () => selectDemo(tab.dataset.demoTab));
      tab.addEventListener("keydown", (event) => {
        let nextIndex = -1;
        if (event.key === "ArrowRight") nextIndex = (i + 1) % tabs.length;
        else if (event.key === "ArrowLeft") nextIndex = (i - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") nextIndex = 0;
        else if (event.key === "End") nextIndex = tabs.length - 1;
        if (nextIndex >= 0) {
          event.preventDefault();
          tabs[nextIndex].focus();
          selectDemo(tabs[nextIndex].dataset.demoTab);
        }
      });
    }

    syncControls();
    wide.addEventListener("change", () => { if (wide.matches) insertFrame(); else removeFrame(); });
    insertFrame();

    function labelSwitch() { if (themeSwitch) themeSwitch.textContent = effectiveTheme() === "dark" ? "Light" : "Dark"; }
    labelSwitch();
    systemDark.addEventListener("change", () => { labelSwitch(); if (iframe && !root.dataset.theme) { removeFrame(); insertFrame(); } });
    themeSwitch?.addEventListener("click", () => {
      const next = effectiveTheme() === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      store(next);
      labelSwitch();
      if (iframe) { removeFrame(); insertFrame(); }
    });

    // Copy as LaTeX output of the demo's first pane, shortened cleanly with valid syntax:
    // preamble + axis options through `]`, then first plot + one coordinate row + `};`, legend, markers and closing.
    const tex = document.querySelector("[data-tex]");
    if (tex) {
      fetch(tex.dataset.tex).then((response) => response.ok ? response.text() : Promise.reject(new Error(String(response.status)))).then((text) => {
        const lines = text.replace(/\s+$/, "").split("\n");
        const clip = (line) => line.length > 78 ? `${line.slice(0, 76)} …` : line;
        const axisClose = lines.findIndex((line) => line.trim() === "]");
        const plotStart = lines.findIndex((line, i) => i > axisClose && line.trim().startsWith("\\addplot"));
        const plotEnd = lines.findIndex((line, i) => i > plotStart && line.trim() === "};");
        if (axisClose >= 0 && plotStart > axisClose && plotEnd > plotStart + 2) {
          const head = lines.slice(0, Math.min(axisClose, 12));
          const axisTail = axisClose > 12 ? ["      …", lines[axisClose]] : [lines[axisClose]];
          const plotSample = [lines[plotStart], lines[plotStart + 1], "        …", lines[plotEnd]];
          const tail = lines.slice(plotEnd + 1);
          tex.textContent = [...head, ...axisTail, ...plotSample, ...tail].map(clip).join("\n");
        } else {
          tex.textContent = lines.map(clip).join("\n");
        }
      }).catch(() => { /* keep the link to the file */ });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
