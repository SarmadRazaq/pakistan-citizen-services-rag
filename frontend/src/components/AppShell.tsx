"use client";

import { useEffect, useState, type ReactNode } from "react";

import { USE_MOCKS } from "@/lib/config";
import { useSidebarCollapsed } from "@/lib/settings";

import { MenuIcon, PlusIcon, SidebarIcon } from "./Icons";
import { SettingsDialog } from "./SettingsDialog";
import { useSession } from "./Session";
import { SidebarContent } from "./Sidebar";
import { ConversationsProvider, useConversations } from "./chat/Conversations";
import { IconButton } from "./chat/IconButton";
import { cx } from "./ui";

function Shell({ children }: { children: ReactNode }) {
  const { error } = useSession();
  const { newChat, sidebarOpen, setSidebarOpen } = useConversations();
  const [collapsed, setCollapsed] = useSidebarCollapsed();
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Ctrl/Cmd+Shift+O starts a new chat from anywhere (the same shortcut ChatGPT uses).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        newChat();
      }
      if (e.key === "Escape" && sidebarOpen && !e.defaultPrevented) {
        e.preventDefault();
        setSidebarOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [newChat, sidebarOpen, setSidebarOpen]);

  const closeDrawer = () => setSidebarOpen(false);

  return (
    <div className="flex h-dvh overflow-hidden bg-bg">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:start-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      {/* Desktop column */}
      {!collapsed && (
        <aside aria-label="Sidebar" className="hidden w-[280px] shrink-0 border-e border-border bg-sidebar md:block">
          <SidebarContent
            onNavigate={() => {}}
            onOpenSettings={() => setSettingsOpen(true)}
            onCollapse={() => setCollapsed(true)}
          />
        </aside>
      )}

      {/* Mobile drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button
            type="button"
            aria-label="Close menu"
            tabIndex={-1}
            onClick={closeDrawer}
            className="anim-fade absolute inset-0 bg-[var(--scrim)]"
          />
          <aside
            aria-label="Sidebar"
            className="drawer-start absolute inset-y-0 start-0 w-[min(20rem,86vw)] border-e border-border bg-sidebar shadow-pop"
          >
            <SidebarContent
              onNavigate={closeDrawer}
              onOpenSettings={() => {
                closeDrawer();
                setSettingsOpen(true);
              }}
              onClose={closeDrawer}
            />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col" inert={sidebarOpen ? true : undefined}>
        <header className={cx("flex h-12 shrink-0 items-center gap-1 px-2", collapsed ? "" : "md:hidden")}>
          <IconButton
            label="Open sidebar"
            onClick={() => (window.matchMedia("(min-width: 768px)").matches ? setCollapsed(false) : setSidebarOpen(true))}
            className="h-11 w-11"
          >
            <span className="md:hidden">
              <MenuIcon size={22} />
            </span>
            <span className="hidden md:inline">
              <SidebarIcon size={20} />
            </span>
          </IconButton>
          <IconButton label="New chat" onClick={newChat} className="h-11 w-11">
            <PlusIcon size={22} />
          </IconButton>
          <span className="ms-2 truncate font-semibold md:hidden">Citizen Services</span>
        </header>

        {USE_MOCKS && (
          <p className="shrink-0 border-y border-border bg-warn/10 px-4 py-1 text-center text-sm text-fg">
            Mock mode: every answer, fee and document here is sample data, not official information.
          </p>
        )}
        {error && (
          <p role="alert" className="shrink-0 border-y border-border bg-bad/10 px-4 py-1 text-center text-sm text-fg">
            Could not load your account ({error.title}
            {error.detail && error.detail !== error.title ? `: ${error.detail}` : ""}). Some controls may be hidden.
          </p>
        )}

        <main id="main" className="min-h-0 flex-1 overflow-y-auto">
          {children}
        </main>
      </div>

      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <ConversationsProvider>
      <Shell>{children}</Shell>
    </ConversationsProvider>
  );
}
