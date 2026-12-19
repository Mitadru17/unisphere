import { useCallback, useEffect, useState } from "react";
import { useLiveUpdates } from "../lib/useLiveUpdates";
import { ArrowLeft, ArrowsClockwise, SignOut, Star } from "@phosphor-icons/react";
import { Monitor, Moon, Sun } from "lucide-react";
import { api, formatRelativeTime } from "../lib/api";
import { useTheme } from "../lib/useTheme";
import type { AdminClubRow, AdminReviewRow, AdminUserRow } from "../lib/types";
import { Avatar, Badge, BrandMark, ConfirmDialog, ToastProvider, useToast } from "../components/ui";

type AdminTab = "pending" | "students" | "clubs" | "reviews" | "reports";

function AdminContent() {
    const { toast } = useToast();
    const { mode, resolved, cycleMode } = useTheme();
    const ThemeIcon = mode === "system" ? Monitor : resolved === "dark" ? Moon : Sun;
    const [tab, setTab] = useState<AdminTab>(() => {
        const h = (window.location.hash || "").replace("#", "");
        return ["pending", "students", "clubs", "reviews", "reports"].includes(h) ? (h as AdminTab) : "pending";
    });

    const [users, setUsers] = useState<AdminUserRow[]>([]);
    const [pendingUsers, setPendingUsers] = useState<AdminUserRow[]>([]);
    const [isDemo, setIsDemo] = useState(false);
    const [stats, setStats] = useState({ total: 0, pending: 0, approved: 0, rejected: 0 });
    const [adminClubs, setAdminClubs] = useState<AdminClubRow[]>([]);
    const [clubCounts, setClubCounts] = useState({ pending: 0, approved: 0, rejected: 0 });
    const [clubStatusFilter, setClubStatusFilter] = useState<"pending" | "approved" | "rejected" | "all">("pending");
    const [reviews, setReviews] = useState<AdminReviewRow[]>([]);
    const [reports, setReports] = useState<Record<string, unknown> | null>(null);

    const [pendingQuery, setPendingQuery] = useState("");
    const [studentsQuery, setStudentsQuery] = useState("");
    const [statusFilter, setStatusFilter] = useState("all");

    const [confirmState, setConfirmState] = useState<{
        open: boolean;
        title: string;
        message: string;
        confirmLabel: string;
        danger: boolean;
        onConfirm: () => void;
    }>({ open: false, title: "", message: "", confirmLabel: "Confirm", danger: false, onConfirm: () => {} });

    const loadAll = useCallback(async () => {
        const [uRes, rRes, cRes] = await Promise.all([
            api<{ users: AdminUserRow[]; pendingUsers: AdminUserRow[]; stats: typeof stats; isDemo?: boolean }>("/api/admin/users"),
            api<{ reviews: AdminReviewRow[] }>("/api/admin/reviews"),
            api<{ clubs: AdminClubRow[]; counts: typeof clubCounts }>(`/api/admin/clubs?status=${clubStatusFilter}`)
        ]);
        if (uRes.status === 401 || uRes.status === 403) {
            window.location.href = "/auth/login.html?next=%2Fadmin%2Fadmin.html";
            return;
        }
        if (uRes.ok && uRes.data.success) {
            setIsDemo(Boolean(uRes.data.isDemo));
            setUsers(uRes.data.users || []);
            setPendingUsers(uRes.data.pendingUsers || []);
            setStats(uRes.data.stats || { total: 0, pending: 0, approved: 0, rejected: 0 });
        }
        if (rRes.ok && rRes.data.success) {
            setReviews(rRes.data.reviews || []);
        }
        if (cRes.ok && cRes.data.success) {
            setAdminClubs(cRes.data.clubs || []);
            setClubCounts(cRes.data.counts || { pending: 0, approved: 0, rejected: 0 });
        }
    }, [clubStatusFilter]);

    const handleClubStatus = async (c: AdminClubRow, status: "approved" | "rejected") => {
        const res = await api(`/api/admin/clubs/${c.id}/status`, {
            method: "PATCH",
            body: { status }
        });
        if (res.ok && res.data.success) {
            toast(`Club "${c.name}" ${status}.`, "success");
            await loadAll();
            if (tab === "reports") await loadReports();
        } else {
            toast(res.data.message || "Could not update club status.", "error");
        }
    };

    const loadReports = useCallback(async () => {
        const res = await api<Record<string, unknown>>("/api/admin/reports");
        if (res.ok && res.data.success) setReports(res.data);
    }, []);

    useEffect(() => {
        loadAll();
    }, [loadAll]);

    useEffect(() => {
        if (tab === "reports") loadReports();
    }, [tab, loadReports]);
    useLiveUpdates(true, topics => {
        if (topics.has("admin") || topics.has("clubs")) {
            void loadAll();
            if (tab === "reports") void loadReports();
        }
    });

    const switchTab = (next: AdminTab) => {
        setTab(next);
        window.history.replaceState(null, "", `#${next}`);
    };

    const matchesQuery = (u: AdminUserRow, q: string) => {
        const clean = q.trim().toLowerCase();
        if (!clean) return true;
        return `${u.full_name || ""} ${u.email} ${u.student_id} ${u.department || ""} ${u.course || ""}`.toLowerCase().includes(clean);
    };

    const pendingReviewsCount = reviews.filter(r => r.status === "pending").length;

    const handleUserStatus = (u: AdminUserRow, status: "approved" | "rejected") => {
        const name = u.full_name?.trim() || u.email;
        setConfirmState({
            open: true,
            title: status === "approved" ? `Approve ${name}?` : `Reject ${name}?`,
            message:
                status === "approved"
                    ? `${name} will gain full member access to Unisphere.`
                    : `${name} will be blocked from signing in and any active sessions will be revoked.`,
            confirmLabel: status === "approved" ? "Approve Student" : "Reject Student",
            danger: status === "rejected",
            onConfirm: async () => {
                const res = await api("/api/admin/users/status", { method: "PATCH", body: { userId: u.id, status } });
                if (res.ok && res.data.success) {
                    toast(`${name} ${status}.`, "success");
                    await loadAll();
                    if (tab === "reports") await loadReports();
                } else {
                    toast(res.data.message || "Could not update status.", "error");
                }
            }
        });
    };

    const handleReviewStatus = (r: AdminReviewRow, status: "approved" | "rejected") => {
        const name = r.full_name?.trim() || r.email;
        setConfirmState({
            open: true,
            title: status === "approved" ? `Publish review by ${name}?` : `Reject review by ${name}?`,
            message:
                status === "approved"
                    ? `This review will appear publicly on the Unisphere homepage with first-name and department attribution only.`
                    : `This review will stay hidden from the public homepage.`,
            confirmLabel: status === "approved" ? "Publish Review" : "Reject Review",
            danger: status === "rejected",
            onConfirm: async () => {
                const res = await api(`/api/admin/reviews/${r.id}/status`, { method: "PATCH", body: { status } });
                if (res.ok && res.data.success) {
                    toast(`Review ${status}.`, "success");
                    await loadAll();
                    if (tab === "reports") await loadReports();
                }
            }
        });
    };

    const renderUserCard = (u: AdminUserRow) => {
        const displayName = u.full_name?.trim() || "Profile incomplete";
        return (
            <article key={u.id} className="bg-surface border border-rule rounded-xl p-4 flex flex-col gap-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                        <Avatar name={displayName} src={u.profile_picture} />
                        <div className="min-w-0">
                            <h3 className="text-base font-semibold text-ink m-0">{displayName}</h3>
                            <p className="font-mono text-xs text-ink-2 mt-0.5 mb-0 break-all">
                                {u.email} · {u.student_id}
                            </p>
                            <div className="flex flex-wrap gap-1.5 mt-2">
                                <Badge tone={u.account_status === "approved" ? "forest" : u.account_status === "rejected" ? "crimson" : "ochre"}>
                                    {u.account_status}
                                </Badge>
                                <Badge tone={u.email_verified ? "forest" : "ochre"}>
                                    {u.email_verified ? "Email verified" : "Email unverified"}
                                </Badge>
                                <Badge tone={u.profile_complete ? "cobalt" : "neutral"}>
                                    {u.profile_complete ? "Profile ready" : "Profile incomplete"}
                                </Badge>
                                {u.is_admin && <Badge tone="cobalt">Admin</Badge>}
                            </div>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        {u.account_status !== "approved" && (
                            <button
                                type="button"
                                onClick={() => handleUserStatus(u, "approved")}
                                className="btn-press min-h-[38px] px-3.5 rounded-md bg-cobalt text-xs font-semibold text-surface hover:bg-cobalt-hover cursor-pointer"
                            >
                                Approve
                            </button>
                        )}
                        {u.account_status !== "rejected" && !u.is_admin && (
                            <button
                                type="button"
                                onClick={() => handleUserStatus(u, "rejected")}
                                className="btn-press min-h-[38px] px-3.5 rounded-md border border-crimson/30 bg-crimson-soft text-xs font-semibold text-crimson cursor-pointer"
                            >
                                Reject
                            </button>
                        )}
                    </div>
                </div>

                <details className="pt-2 border-t border-rule text-xs text-ink-2">
                    <summary className="cursor-pointer font-semibold py-1">Academic &amp; registration details</summary>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2">
                        <div><strong>Department:</strong> {u.department || "—"}</div>
                        <div><strong>Course:</strong> {u.course || "—"}</div>
                        <div><strong>Semester:</strong> {u.semester || "—"}</div>
                        <div><strong>Section:</strong> {u.section || "—"}</div>
                    </div>
                </details>
            </article>
        );
    };

    const filteredPending = pendingUsers.filter(u => matchesQuery(u, pendingQuery));
    const filteredAll = users.filter(u => (statusFilter === "all" || u.account_status === statusFilter) && matchesQuery(u, studentsQuery));

    const act = (reports?.activity as Record<string, number> | undefined) || {};
    const statusRows = (reports?.registrationsByStatus as Array<{ account_status: string; count: number }> | undefined) || [];
    const deptRows = (reports?.registrationsByDepartment as Array<{ department: string; count: number }> | undefined) || [];
    const verif = (reports?.verification as Record<string, number> | undefined) || {};

    return (
        <div className="min-h-dvh bg-paper text-ink grid grid-cols-1 lg:grid-cols-[248px_minmax(0,1fr)]">
            {/* SIDEBAR / MOBILE TOPBAR */}
            <aside className="bg-surface border-b lg:border-b-0 lg:border-r border-rule p-3.5 lg:p-5 flex flex-col gap-3 lg:sticky lg:top-0 lg:h-dvh">
                <div className="flex items-center justify-between gap-2">
                    <BrandMark href="/index.html" subtitle={isDemo ? "Demo Admin" : "Admin"} compact={false} />
                    <a
                        href="/campus.html"
                        className="lg:hidden btn-press inline-flex items-center gap-1 min-h-[36px] px-3 rounded-md border border-rule-strong bg-paper text-xs font-semibold text-ink no-underline"
                    >
                        <ArrowLeft size={14} /> Campus
                    </a>
                </div>

                <nav className="flex lg:flex-col gap-1.5 overflow-x-auto" aria-label="Admin sections">
                    <button
                        type="button"
                        onClick={() => switchTab("pending")}
                        className={`btn-press flex items-center justify-between gap-2 min-h-[40px] px-3 rounded-md text-sm font-semibold whitespace-nowrap cursor-pointer ${
                            tab === "pending" ? "bg-cobalt text-surface" : "text-ink-2 hover:bg-paper-warm"
                        }`}
                    >
                        <span>Pending Queue</span>
                        <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-terracotta text-surface tabular-nums">{stats.pending}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => switchTab("students")}
                        className={`btn-press flex items-center justify-between gap-2 min-h-[40px] px-3 rounded-md text-sm font-semibold whitespace-nowrap cursor-pointer ${
                            tab === "students" ? "bg-cobalt text-surface" : "text-ink-2 hover:bg-paper-warm"
                        }`}
                    >
                        <span>All Students</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => switchTab("clubs")}
                        className={`btn-press flex items-center justify-between gap-2 min-h-[40px] px-3 rounded-md text-sm font-semibold whitespace-nowrap cursor-pointer ${
                            tab === "clubs" ? "bg-cobalt text-surface" : "text-ink-2 hover:bg-paper-warm"
                        }`}
                    >
                        <span>Clubs Queue</span>
                        {clubCounts.pending > 0 && (
                            <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-ochre text-surface tabular-nums">{clubCounts.pending}</span>
                        )}
                    </button>
                    <button
                        type="button"
                        onClick={() => switchTab("reviews")}
                        className={`btn-press flex items-center justify-between gap-2 min-h-[40px] px-3 rounded-md text-sm font-semibold whitespace-nowrap cursor-pointer ${
                            tab === "reviews" ? "bg-cobalt text-surface" : "text-ink-2 hover:bg-paper-warm"
                        }`}
                    >
                        <span>Student Reviews</span>
                        {pendingReviewsCount > 0 && (
                            <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-ochre text-surface tabular-nums">{pendingReviewsCount}</span>
                        )}
                    </button>
                    <button
                        type="button"
                        onClick={() => switchTab("reports")}
                        className={`btn-press flex items-center justify-between gap-2 min-h-[40px] px-3 rounded-md text-sm font-semibold whitespace-nowrap cursor-pointer ${
                            tab === "reports" ? "bg-cobalt text-surface" : "text-ink-2 hover:bg-paper-warm"
                        }`}
                    >
                        <span>Reports</span>
                    </button>
                </nav>

                <div className="hidden lg:flex flex-col gap-2 mt-auto pt-4 border-t border-rule">
                    <button
                        type="button"
                        onClick={cycleMode}
                        className="btn-press inline-flex items-center justify-center gap-1.5 min-h-[38px] rounded-md border border-rule-strong bg-paper text-xs font-semibold text-ink hover:bg-paper-warm cursor-pointer"
                    >
                        <ThemeIcon size={14} /> Theme: {mode}
                    </button>
                    <a
                        href="/campus.html"
                        className="btn-press inline-flex items-center justify-center gap-1.5 min-h-[40px] rounded-md border border-rule-strong bg-paper text-xs font-semibold text-ink no-underline hover:bg-paper-warm"
                    >
                        <ArrowLeft size={14} /> Back to Campus
                    </a>
                    <button
                        type="button"
                        onClick={async () => {
                            await api("/api/logout", { method: "POST" });
                            window.location.href = "/index.html";
                        }}
                        className="btn-press inline-flex items-center justify-center gap-1.5 min-h-[40px] rounded-md text-xs font-semibold text-crimson hover:bg-crimson-soft cursor-pointer"
                    >
                        <SignOut size={15} /> Sign Out
                    </button>
                </div>
            </aside>

            {/* MAIN CONTENT */}
            <main className="max-w-[1040px] w-full mx-auto px-4 sm:px-8 py-6 lg:py-8 flex flex-col gap-6">
                <header className="flex flex-wrap items-end justify-between gap-3">
                    <div>
                        <h1 className="font-serif text-3xl sm:text-4xl font-normal tracking-[-0.025em] m-0">Campus Administration</h1>
                        <p className="text-sm text-ink-2 mt-1 mb-0">Verify JIS University, Agarpara student registrations and moderate reviews.</p>
                    </div>
                    <button
                        type="button"
                        onClick={async () => {
                            await loadAll();
                            if (tab === "reports") await loadReports();
                            toast("Dashboard refreshed.", "info");
                        }}
                        className="btn-press inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-md border border-rule-strong bg-surface text-xs font-semibold text-ink hover:bg-paper-warm cursor-pointer"
                    >
                        <ArrowsClockwise size={15} /> Refresh
                    </button>
                </header>

                {/* COMPACT SUMMARY STRIP */}
                <section className="grid grid-cols-2 sm:grid-cols-4 gap-3" aria-label="Account counts">
                    <div className="bg-surface border border-terracotta/40 rounded-xl p-3.5">
                        <span className="text-xs font-semibold text-ink-2">Pending</span>
                        <strong className="block font-serif text-3xl font-normal text-terracotta tabular-nums mt-0.5">{stats.pending}</strong>
                    </div>
                    <div className="bg-surface border border-rule rounded-xl p-3.5">
                        <span className="text-xs font-semibold text-ink-2">Approved</span>
                        <strong className="block font-serif text-3xl font-normal text-ink tabular-nums mt-0.5">{stats.approved}</strong>
                    </div>
                    <div className="bg-surface border border-rule rounded-xl p-3.5">
                        <span className="text-xs font-semibold text-ink-2">Rejected</span>
                        <strong className="block font-serif text-3xl font-normal text-ink tabular-nums mt-0.5">{stats.rejected}</strong>
                    </div>
                    <div className="bg-surface border border-rule rounded-xl p-3.5">
                        <span className="text-xs font-semibold text-ink-2">Total Accounts</span>
                        <strong className="block font-serif text-3xl font-normal text-ink tabular-nums mt-0.5">{stats.total}</strong>
                    </div>
                </section>

                {/* PENDING TAB */}
                {tab === "pending" && (
                    <section className="flex flex-col gap-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <h2 className="font-serif text-2xl font-normal m-0">Pending Approval</h2>
                            <input
                                type="search"
                                value={pendingQuery}
                                onChange={e => setPendingQuery(e.target.value)}
                                placeholder="Search pending students..."
                                aria-label="Search pending students"
                                className="min-h-[40px] min-w-[240px] px-3.5 rounded-md border border-rule-strong bg-surface text-sm"
                            />
                        </div>
                        <div className="flex flex-col gap-3">
                            {filteredPending.length > 0 ? (
                                filteredPending.map(renderUserCard)
                            ) : (
                                <div className="bg-surface border border-dashed border-rule-strong rounded-xl p-8 text-center text-sm text-ink-2">
                                    No pending registrations awaiting review.
                                </div>
                            )}
                        </div>
                    </section>
                )}

                {/* ALL STUDENTS TAB */}
                {tab === "students" && (
                    <section className="flex flex-col gap-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <h2 className="font-serif text-2xl font-normal m-0">All Accounts</h2>
                            <div className="flex flex-wrap gap-2">
                                <input
                                    type="search"
                                    value={studentsQuery}
                                    onChange={e => setStudentsQuery(e.target.value)}
                                    placeholder="Search name, email, ID..."
                                    aria-label="Search all accounts"
                                    className="min-h-[40px] min-w-[220px] px-3.5 rounded-md border border-rule-strong bg-surface text-sm"
                                />
                                <select
                                    value={statusFilter}
                                    onChange={e => setStatusFilter(e.target.value)}
                                    aria-label="Filter by status"
                                    className="min-h-[40px] px-3 rounded-md border border-rule-strong bg-surface text-sm"
                                >
                                    <option value="all">All statuses</option>
                                    <option value="pending">Pending</option>
                                    <option value="approved">Approved</option>
                                    <option value="rejected">Rejected</option>
                                </select>
                            </div>
                        </div>
                        <div className="flex flex-col gap-3">
                            {filteredAll.length > 0 ? (
                                filteredAll.map(renderUserCard)
                            ) : (
                                <div className="bg-surface border border-dashed border-rule-strong rounded-xl p-8 text-center text-sm text-ink-2">
                                    No matching accounts.
                                </div>
                            )}
                        </div>
                    </section>
                )}

                {/* CLUBS QUEUE TAB */}
                {tab === "clubs" && (
                    <section className="space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                                <h1 className="font-display text-2xl font-semibold m-0">Campus Clubs Moderation</h1>
                                <p className="text-sm text-ink-2 m-0 mt-0.5">
                                    Approve student-proposed clubs so they appear in the directory and unlock sub-group chats.
                                </p>
                            </div>
                            <div className="flex items-center gap-1.5">
                                {(["pending", "approved", "rejected", "all"] as const).map(st => (
                                    <button
                                        key={st}
                                        type="button"
                                        onClick={() => setClubStatusFilter(st)}
                                        className={`btn-press px-3 py-1.5 rounded-md text-xs font-semibold capitalize cursor-pointer ${
                                            clubStatusFilter === st
                                                ? "bg-cobalt text-surface"
                                                : "border border-rule bg-surface text-ink-2 hover:text-ink"
                                        }`}
                                    >
                                        {st}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className="flex flex-col gap-3">
                            {adminClubs.length > 0 ? (
                                adminClubs.map(c => (
                                    <article key={c.id} className="bg-surface border border-rule rounded-xl p-5 flex flex-wrap items-start justify-between gap-4">
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span
                                                    className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-white text-[11px] font-bold"
                                                    style={{ backgroundColor: c.accent_color || "#5849E8" }}
                                                >
                                                    {c.name.slice(0, 2).toUpperCase()}
                                                </span>
                                                <h3 className="font-display text-lg font-semibold m-0 text-ink">{c.name}</h3>
                                                <Badge tone={c.status === "approved" ? "forest" : c.status === "rejected" ? "crimson" : "ochre"}>
                                                    {c.status}
                                                </Badge>
                                                <Badge tone="neutral">{c.category || "General"}</Badge>
                                            </div>
                                            {c.description && (
                                                <p className="text-sm text-ink-2 mt-2 mb-0">{c.description}</p>
                                            )}
                                            <p className="font-mono text-xs text-ink-2 mt-2 mb-0">
                                                Proposed by {c.creator_name || c.creator_email || "Student"} ({c.creator_department || "—"}) · {formatRelativeTime(c.created_at)}
                                            </p>
                                        </div>
                                        <div className="flex items-center gap-2 shrink-0">
                                            {c.status !== "approved" && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleClubStatus(c, "approved")}
                                                    className="btn-press min-h-[38px] px-3.5 rounded-md bg-cobalt text-xs font-semibold text-surface hover:bg-cobalt-hover cursor-pointer"
                                                >
                                                    Approve Club
                                                </button>
                                            )}
                                            {c.status !== "rejected" && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleClubStatus(c, "rejected")}
                                                    className="btn-press min-h-[38px] px-3.5 rounded-md border border-crimson/30 bg-crimson-soft text-xs font-semibold text-crimson cursor-pointer"
                                                >
                                                    Decline
                                                </button>
                                            )}
                                        </div>
                                    </article>
                                ))
                            ) : (
                                <div className="bg-surface border border-dashed border-rule-strong rounded-xl p-8 text-center text-sm text-ink-2">
                                    No clubs in this queue.
                                </div>
                            )}
                        </div>
                    </section>
                )}

                {/* STUDENT REVIEWS MODERATION TAB */}
                {tab === "reviews" && (
                    <section className="flex flex-col gap-4">
                        <div>
                            <h2 className="font-serif text-2xl font-normal m-0">Student Reviews Moderation</h2>
                            <p className="text-sm text-ink-2 mt-1 mb-0">
                                Only approved reviews with explicit public consent appear on the Unisphere homepage.
                            </p>
                        </div>
                        <div className="flex flex-col gap-3">
                            {reviews.length > 0 ? (
                                reviews.map(r => (
                                    <article key={r.id} className="bg-surface border border-rule rounded-xl p-5 flex flex-col gap-3">
                                        <div className="flex flex-wrap items-start justify-between gap-3">
                                            <div>
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    <span className="inline-flex items-center gap-1 text-ochre font-mono text-sm font-semibold">
                                                        <Star size={16} weight="fill" /> {r.rating}.0 / 5
                                                    </span>
                                                    <Badge tone={r.status === "approved" ? "forest" : r.status === "rejected" ? "crimson" : "ochre"}>
                                                        {r.status}
                                                    </Badge>
                                                    <span className="text-xs text-ink-muted">{formatRelativeTime(r.updated_at)}</span>
                                                </div>
                                                {r.title && <h3 className="font-serif text-xl font-normal m-0 mt-1.5">{r.title}</h3>}
                                                <p className="text-sm text-ink-2 mt-1.5 mb-0 whitespace-pre-wrap">{r.body}</p>
                                                <p className="font-mono text-xs text-ink-2 mt-2 mb-0">
                                                    Submitted by {r.full_name || r.email} ({r.department || "—"} · {r.course || "—"}) · Public consent: {r.public_consent ? "Yes" : "No"}
                                                </p>
                                            </div>
                                            <div className="flex items-center gap-2">
                                                {r.status !== "approved" && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleReviewStatus(r, "approved")}
                                                        className="btn-press min-h-[38px] px-3.5 rounded-md bg-cobalt text-xs font-semibold text-surface hover:bg-cobalt-hover cursor-pointer"
                                                    >
                                                        Approve &amp; Publish
                                                    </button>
                                                )}
                                                {r.status !== "rejected" && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleReviewStatus(r, "rejected")}
                                                        className="btn-press min-h-[38px] px-3.5 rounded-md border border-crimson/30 bg-crimson-soft text-xs font-semibold text-crimson cursor-pointer"
                                                    >
                                                        Reject
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    </article>
                                ))
                            ) : (
                                <div className="bg-surface border border-dashed border-rule-strong rounded-xl p-8 text-center text-sm text-ink-2">
                                    No student reviews submitted yet.
                                </div>
                            )}
                        </div>
                    </section>
                )}

                {/* REPORTS TAB */}
                {tab === "reports" && (
                    <section className="flex flex-col gap-4">
                        <h2 className="font-serif text-2xl font-normal m-0">Aggregate Status Report</h2>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div className="bg-surface border border-rule rounded-xl p-5">
                                <h3 className="font-serif text-xl font-normal m-0 mb-3">Registration Status</h3>
                                <div className="flex flex-col gap-2 text-sm">
                                    {statusRows.map(r => (
                                        <div key={r.account_status} className="flex justify-between py-1.5 border-b border-rule capitalize">
                                            <span className="text-ink-2">{r.account_status}</span>
                                            <strong className="tabular-nums">{r.count}</strong>
                                        </div>
                                    ))}
                                    <div className="flex justify-between py-1.5 border-b border-rule">
                                        <span className="text-ink-2">Email verified</span>
                                        <strong className="tabular-nums">{verif.emailVerified ?? 0}</strong>
                                    </div>
                                    <div className="flex justify-between py-1.5">
                                        <span className="text-ink-2">Pending &amp; ready for review</span>
                                        <strong className="tabular-nums">{verif.readyForReview ?? 0}</strong>
                                    </div>
                                </div>
                            </div>

                            <div className="bg-surface border border-rule rounded-xl p-5">
                                <h3 className="font-serif text-xl font-normal m-0 mb-3">Campus Activity Totals</h3>
                                <div className="flex flex-col gap-2 text-sm">
                                    {[
                                        ["Posts published", act.posts],
                                        ["Events scheduled", act.events],
                                        ["Event RSVPs", act.event_rsvps],
                                        ["Student clubs", act.clubs],
                                        ["Club memberships", act.club_memberships],
                                        ["Open Lost & Found", act.open_lost_found],
                                        ["Approved student reviews", act.approved_reviews],
                                        ["Pending student reviews", act.pending_reviews]
                                    ].map(([label, val]) => (
                                        <div key={String(label)} className="flex justify-between py-1.5 border-b border-rule last:border-b-0">
                                            <span className="text-ink-2">{label}</span>
                                            <strong className="tabular-nums">{val ?? 0}</strong>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            <div className="bg-surface border border-rule rounded-xl p-5 md:col-span-2">
                                <h3 className="font-serif text-xl font-normal m-0 mb-3">Accounts by Department</h3>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-2 text-sm">
                                    {deptRows.map(d => (
                                        <div key={d.department} className="flex justify-between py-1.5 border-b border-rule">
                                            <span className="text-ink-2">{d.department}</span>
                                            <strong className="tabular-nums">{d.count}</strong>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </div>
                    </section>
                )}
            </main>

            <ConfirmDialog
                open={confirmState.open}
                onOpenChange={open => setConfirmState(prev => ({ ...prev, open }))}
                title={confirmState.title}
                message={confirmState.message}
                confirmLabel={confirmState.confirmLabel}
                danger={confirmState.danger}
                onConfirm={confirmState.onConfirm}
            />
        </div>
    );
}

export function AdminPage() {
    return (
        <ToastProvider>
            <AdminContent />
        </ToastProvider>
    );
}
