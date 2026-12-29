import { createElement, ArrowUpRight } from "lucide";
import { $, escapeHtml } from "./dom";
import { showMarketDesk } from "./marketDesk";
import { marketFeed } from "./marketFeed";
import "./marketBrief.css";

type Article = { title: string; link: string; pubDate: string; source: string; topic?: string };

const dates = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Manila",
});
const target = $("marketNews");

function newsMarkup(articles: Article[]) {
  const links = articles
    .filter(
      (article) =>
        article?.title &&
        article.source &&
        /^https:\/\//i.test(article.link) &&
        Number.isFinite(Date.parse(article.pubDate)),
    )
    .slice(0, 6);
  if (!links.length) throw new Error("No headlines");
  const arrow = createElement(ArrowUpRight, { "aria-hidden": "true" }).outerHTML;
  return (
    '<ul class="news-list">' +
    links
      .map(
        ({ title, source, link, pubDate, topic }) =>
          `<li><a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">
        <span class="story-meta">
          ${topic ? `<strong>${escapeHtml(topic)}</strong>` : ""}
          <time datetime="${escapeHtml(pubDate)}">${dates.format(new Date(pubDate))}</time>
        </span>
        <span class="story-title">${escapeHtml(title)} ${arrow}</span>
        <span class="story-source">${escapeHtml(source)}</span>
      </a></li>`,
      )
      .join("") +
    "</ul>"
  );
}

let headlines = "";
function renderNews(stale: boolean) {
  target.removeAttribute("aria-busy");
  const content = headlines
    ? headlines + (stale ? '<p class="feed-notice">Update failed. Showing saved data.</p>' : "")
    : '<p class="mute">Headlines are temporarily unavailable. We’ll try again automatically.</p>';
  if (target.innerHTML !== content) {
    // Keep the focused link in place when the server returns the same stories.
    const focus = document.activeElement;
    const href = focus instanceof HTMLAnchorElement && target.contains(focus) ? focus.href : null;
    target.innerHTML = content;
    if (href)
      Array.from(target.querySelectorAll("a"))
        .find((a) => a.href === href)
        ?.focus({ preventScroll: true });
  }
}

const news = marketFeed(
  "/api/pineapple-news",
  (data, headers) => {
    headlines = newsMarkup(data as Article[]);
    renderNews(headers.get("X-Data-Stale") === "true");
  },
  () => renderNews(true),
  300,
);

export function showMarketBrief() {
  if (!target.children.length) {
    target.setAttribute("aria-busy", "true");
    target.innerHTML = `<div aria-hidden="true" class="placeholders">${"<span></span>".repeat(4)}</div>`;
  }
  void news();
  showMarketDesk();
}

function refreshVisible() {
  if (!document.hidden && !$("market").hidden) showMarketBrief();
}
document.addEventListener("visibilitychange", refreshVisible);
window.setInterval(refreshVisible, 5000);
