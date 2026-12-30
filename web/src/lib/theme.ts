import { useEffect, useState } from "react";

export type ThemeChoice = "dark" | "light" | "system";

const KEY = "vantage-theme";
const prefersLight = () => window.matchMedia("(prefers-color-scheme: light)");

function apply(choice: ThemeChoice): void {
  const theme = choice === "system" ? (prefersLight().matches ? "light" : "dark") : choice;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#f6f4fa" : "#0b0a10");
}

export function useTheme(): [ThemeChoice, (choice: ThemeChoice) => void] {
  const [choice, setChoice] = useState<ThemeChoice>(() => {
    const saved = localStorage.getItem(KEY);
    return saved === "light" || saved === "system" ? saved : "dark";
  });
  useEffect(() => {
    localStorage.setItem(KEY, choice);
    apply(choice);
    if (choice !== "system") return;
    const media = prefersLight();
    const onChange = () => apply("system");
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [choice]);
  return [choice, setChoice];
}
