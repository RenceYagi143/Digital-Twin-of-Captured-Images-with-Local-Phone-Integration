import "@fontsource-variable/inter/standard.css";
import "./styles.css";
import "./workspace.css";
import "./bento.css";
import "./pages/dashboard.css";
import "./pages/twin.css";
import "./pages/phenology.css";
import "./pages/health.css";
import "./pages/market.css";
import "./pages/fields.css";
import {
  createIcons,
  ArrowDown,
  ArrowUpRight,
  Bell,
  Box,
  CalendarDays,
  Camera,
  Download,
  Droplets,
  Ellipsis,
  House,
  LayoutDashboard,
  Leaf,
  MapPin,
  Maximize,
  Menu,
  Minus,
  Plus,
  Printer,
  RefreshCw,
  Settings2,
  TrendingUp,
  X,
} from "lucide";
import { $, $$ } from "./dom";
import { mountRibbons } from "./ribbons";
import { mountHeroFarm } from "./heroFarm";
import "./app";

createIcons({
  icons: {
    ArrowDown,
    ArrowUpRight,
    Bell,
    Box,
    CalendarDays,
    Camera,
    Download,
    Droplets,
    Ellipsis,
    House,
    LayoutDashboard,
    Leaf,
    MapPin,
    Maximize,
    Menu,
    Minus,
    Plus,
    Printer,
    RefreshCw,
    Settings2,
    TrendingUp,
    X,
  },
  attrs: { "aria-hidden": "true" },
});

const menu = $("menu");
const links = $("links");
function toggleMenu(open: boolean) {
  menu.setAttribute("aria-expanded", String(open));
  links.classList.toggle("open", open);
}
menu.onclick = () => {
  const open = !links.classList.contains("open");
  toggleMenu(open);
  if (open) links.querySelector("a")?.focus();
};
document.addEventListener("click", (event) => {
  if (!menu.contains(event.target as Node)) toggleMenu(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && links.classList.contains("open")) {
    toggleMenu(false);
    menu.focus();
  }
});
// WebKit can blur the prior link before delivering a tap to the next one.
// Only close on a confirmed focus move outside the navigation.
document.addEventListener("focusin", (event) => {
  if (!$("nav").contains(event.target as Node)) toggleMenu(false);
});
// Bottom navigation: the five primary pages stay one tap away on phones and
// the remaining routes live in a sheet so the bar never crowds.
const moreBtn = $("moreBtn") as HTMLButtonElement;
const moreSheet = $("moreSheet") as HTMLDialogElement;
moreBtn.onclick = () => {
  if (moreSheet.open) {
    moreSheet.close();
  } else {
    moreSheet.showModal();
    moreBtn.setAttribute("aria-expanded", "true");
  }
};
moreSheet.addEventListener("close", () => moreBtn.setAttribute("aria-expanded", "false"));
moreSheet.addEventListener("click", (event) => {
  if (event.target === moreSheet) moreSheet.close();
});
$("moreClose").onclick = () => moreSheet.close();
for (const link of moreSheet.querySelectorAll("a")) link.addEventListener("click", () => moreSheet.close());

function pageTitle() {
  const title = links.querySelector(".on")?.textContent || "Home";
  $("pageTitle").textContent = title;
  document.title =
    title === "Home" ? "PineTwin · 3D digital twin for pineapple farms" : title + " · PineTwin";
}
pageTitle();
window.addEventListener("pagechange", pageTitle);
$("print").onclick = () => window.print();

function jump(id: string) {
  const target = $(id);
  target.focus({ preventScroll: true });
  target.scrollIntoView({
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  });
}
for (const control of $$("[data-jump]")) {
  control.onclick = (e) => {
    e.preventDefault();
    jump(control.dataset.jump!);
  };
}
for (const link of $$<HTMLAnchorElement>(".brand, .links a")) {
  link.addEventListener("click", () => {
    if (link.hash === location.hash) jump("main");
  });
}
const bell = document.querySelector<HTMLAnchorElement>(".bell")!;
function updateBell() {
  const count = $("alertCount").textContent;
  $("alertCount").hidden = count === "0";
  bell.setAttribute("aria-label", "Active alerts, " + count);
}
new MutationObserver(updateBell).observe($("alertCount"), { childList: true });
updateBell();
bell.onclick = () => {
  function navigateToAlerts() {
    if ($("dashboard").hidden) return;
    window.removeEventListener("pagechange", navigateToAlerts);
    if (!$("dashFull").hidden) jump("alertList");
  }
  if (location.hash === "#dashboard" && !$("dashboard").hidden) navigateToAlerts();
  else window.addEventListener("pagechange", navigateToAlerts);
};
$("new").onclick = () => {
  if (!$("fields").hidden) jump("q");
};

// Ribbon backdrop behind the workspace pages (everything except Home).
// Slower than the reference scene so the backdrop drifts instead of flowing.
mountRibbons();

// Contours echo the elevation layer under the example field.
const curves = Array.from({ length: 33 }, (_, i) => {
  const size = 1 - i * 0.028;
  return `<path transform="translate(${i * 5} ${i * -3}) scale(${size})" d="M-684 37C-740-163-600-185-481-226S-306-521-68-498S114-327 314-340S591-395 666-141S477 114 424 264S193 479-46 400S-338 262-452 249S-624 221-684 37Z"/>`;
});
document
  .querySelector(".hero")
  ?.insertAdjacentHTML(
    "afterbegin",
    `<svg class="contours" aria-hidden="true" viewBox="-520 -340 1000 680" fill="none" stroke="currentColor">${curves.join("")}</svg>`,
  );

mountHeroFarm();
