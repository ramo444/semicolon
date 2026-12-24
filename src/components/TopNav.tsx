"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import type { SessionUser } from "@/lib/types";

interface AuthResponse {
  user: SessionUser | null;
  available_demo_users: SessionUser[];
}

export function TopNav() {
  const pathname = usePathname();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [demoUsers, setDemoUsers] = useState<SessionUser[]>([
    { id: "admin", role: "admin", display_name: "Registration Admin" },
    { id: "s1001", role: "student", display_name: "Student S1001" },
    { id: "s1002", role: "student", display_name: "Student S1002" },
  ]);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    fetch("/api/auth", { cache: "no-store" })
      .then((res) => res.json())
      .then((data: AuthResponse) => {
        setUser(data.user);
        if (Array.isArray(data.available_demo_users) && data.available_demo_users.length > 0) {
          setDemoUsers(data.available_demo_users);
        }
      })
      .catch(() => {});
  }, []);

  async function handleSwitch(userId: string) {
    setSwitching(true);
    try {
      if (!userId) {
        await fetch("/api/auth", { method: "DELETE" });
        setUser(null);
      } else {
        const res = await fetch("/api/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ user_id: userId }),
        });
        if (res.ok) {
          const data = (await res.json()) as { user: SessionUser };
          setUser(data.user);
        }
      }
      window.dispatchEvent(new CustomEvent("sra-session-changed"));
    } finally {
      setSwitching(false);
    }
  }

  return (
    <header className="topbar">
      <div className="container topbar-inner">
        <Link href="/" className="brand" id="nav-brand">
          <div className="brand-mark">SR</div>
          <div>
            <div className="brand-title">Smart Registration Advisor</div>
            <div className="brand-sub">المرشد الذكي للتسجيل الجامعي</div>
          </div>
        </Link>

        <nav className="nav-links" aria-label="Main navigation">
          <Link
            href="/"
            id="nav-home"
            className={`nav-link ${pathname === "/" ? "active" : ""}`}
          >
            Overview
          </Link>
          <Link
            href="/admin"
            id="nav-admin"
            className={`nav-link ${pathname?.startsWith("/admin") ? "active" : ""}`}
          >
            /admin · Data & Rules
          </Link>
          <Link
            href="/plan"
            id="nav-plan"
            className={`nav-link ${pathname?.startsWith("/plan") ? "active" : ""}`}
          >
            /plan · Study Plan
          </Link>
          <Link
            href="/advisor"
            id="nav-advisor"
            className={`nav-link ${pathname?.startsWith("/advisor") ? "active" : ""}`}
          >
            /advisor · Schedule
          </Link>
        </nav>

        <div className="session-bar">
          <ShieldCheck size={16} color={user ? "#0f5c5c" : "#768092"} />
          <label htmlFor="role-switcher" className="session-label">
            Session
          </label>
          <select
            id="role-switcher"
            className="session-select"
            value={user?.id ?? ""}
            disabled={switching}
            onChange={(e) => handleSwitch(e.target.value)}
          >
            <option value="">Signed out (Guest)</option>
            {demoUsers.map((u) => (
              <option key={u.id} value={u.id}>
                {u.display_name} ({u.role})
              </option>
            ))}
          </select>
        </div>
      </div>
    </header>
  );
}
