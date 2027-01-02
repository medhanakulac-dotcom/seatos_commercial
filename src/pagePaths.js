// The address-bar path of each tool the sidebar opens, so a page can be linked, reloaded and stepped back to.
// Playbook sections (Home, Sales Process, …) have no path of their own yet: they all live at "/".
export const TOOL_PATHS = {
  "ow-pipeline": "/pipeline-review",
  "ow-home": "/operator-watch",
  "ow-accounts": "/operator-watch/accounts",
  "ow-settings": "/operator-watch/settings",
  calculator: "/calculator",
  proposal: "/proposal",
  contract: "/contract",
  admin: "/admin",
};

const under = (pathname, base) => pathname === base || pathname.startsWith(base + "/");

/** The tool a path belongs to, or null for the Playbook. The longest matching path wins. */
export function toolOfPath(pathname) {
  const path = pathname.replace(/\/+$/, "") || "/";
  const hit = Object.entries(TOOL_PATHS)
    .filter(([, base]) => under(path, base))
    .sort((a, b) => b[1].length - a[1].length)[0];
  return hit ? hit[0] : null;
}

export const pathOfTool = (tool) => (tool && TOOL_PATHS[tool]) || "/";

// Pipeline Review's tabs: /pipeline-review is the overview, /pipeline-review/<slug> any other tab.
const PIPELINE = TOOL_PATHS["ow-pipeline"];
const TAB_SLUGS = { bant: "buyer-readiness" };
const slugOfTab = (tab) => TAB_SLUGS[tab] ?? tab;

/** The Pipeline Review tab the address bar names, out of the given tab keys; the first key when it names none. */
export function pipelineTabOfPath(tabs, pathname = window.location.pathname) {
  if (!under(pathname, PIPELINE)) return tabs[0];
  const slug = pathname.slice(PIPELINE.length + 1).split("/")[0];
  return tabs.find((t) => slugOfTab(t) === slug) ?? tabs[0];
}

/** Puts the tab in the address bar. Does nothing when Pipeline Review is shown somewhere other than its own path. */
export function writePipelineTab(tabs, tab) {
  if (!under(window.location.pathname, PIPELINE)) return;
  const next = tab === tabs[0] ? PIPELINE : `${PIPELINE}/${slugOfTab(tab)}`;
  if (window.location.pathname !== next) window.history.pushState(null, "", next);
}
