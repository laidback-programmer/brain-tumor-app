"use client";

import { useEffect, useState } from "react";
import { BarChart3, Home, UploadCloud } from "lucide-react";
import "./navigation-dock.css";

type Page = "welcome" | "upload" | "progress" | "review";
type Item = "home" | "upload" | "about" | "how";

const SECTIONS: { id: string; item: Item }[] = [
  { id: "how-it-works", item: "how" },
  { id: "model-title", item: "about" },
];

// On narrow screens the page scrolls in the row above the dock.
export function workspaceScroller() {
  const viewport = document.getElementById("app-scroll");
  return viewport?.clientHeight ? viewport : window;
}

export function NavigationDock({
  page,
  disabled,
  onHome,
  onUpload,
  onSection,
}: {
  page: Page;
  disabled?: boolean;
  onHome: () => void;
  onUpload: () => void;
  onSection: (id: string) => void;
}) {
  const [section, setSection] = useState<Item>("home");

  // On the landing page, highlight the section currently on screen.
  useEffect(() => {
    if (page !== "welcome") return;
    const viewport = document.getElementById("app-scroll");
    const sections = SECTIONS.map(({ id, item }) => ({
      element: document.getElementById(id), item,
    }));
    let frame = 0;
    const update = () => {
      frame = 0;
      const scroller = viewport?.clientHeight ? viewport : document.documentElement;
      const { clientHeight, scrollTop, scrollHeight } = scroller;
      let current: Item = "home";
      for (const { element, item } of sections) {
        if (element && element.getBoundingClientRect().top < clientHeight * 0.45)
          current = item;
      }
      const atBottom = scrollTop > 0 && clientHeight + scrollTop >= scrollHeight - 4;
      setSection(atBottom ? "about" : current);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    viewport?.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      viewport?.removeEventListener("scroll", schedule);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, [page]);

  const active: Item | null =
    page === "welcome" ? section : page === "review" ? null : "upload";

  const items = [
    { key: "home", label: "Home", icon: Home, onClick: onHome },
    {
      key: "how",
      label: "How it Works",
      icon: BarChart3,
      onClick: () => onSection("how-it-works"),
    },
    {
      key: "upload",
      label: "Upload MRI",
      icon: UploadCloud,
      onClick: onUpload,
    },
  ];

  return (
    <nav className="nav-dock" aria-label="Main navigation">
      {items.map(({ key, label, icon: ItemIcon, onClick }) => (
        <button
          key={key}
          type="button"
          className="nav-dock-item"
          aria-current={active === key ? "page" : undefined}
          disabled={disabled}
          onClick={onClick}
        >
          <ItemIcon size={20} aria-hidden="true" />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}
