import React, { useCallback, useEffect, useState } from "react";
import { LIVE_EVENT, type LiveTopic } from "../../lib/useLiveUpdates";
import {
    ArrowLeft,
    Camera,
    Check,
    Clock,
    Hash,
    Heart,
    Lock,
    Megaphone,
    MessageCircle,
    Pin,
    Plus,
    Send,
    Settings,
    ShieldCheck,
    Sparkles,
    Trash2,
    UserMinus,
    UserPlus,
    Users,
    X
} from "lucide-react";
import { apiJson, formatRelativeTime } from "../../lib/api";
import {
    Club,
    ClubChannel,
    ClubChannelMessage,
    ClubJoinRequest,
    ClubMember,
    ClubPost,
    ClubPostComment,
    GlobalSearchResult,
    User
} from "../../lib/types";
import { Avatar, ConfirmDialog, ModalDialog, useToast } from "../ui";

const CLUB_CATEGORIES = ["General", "Tech & Coding", "Cultural & Arts", "Sports", "Photography & Media", "Academic & Research"];
const CLUB_COLORS = ["#5849E8", "#0F766E", "#D97706", "#DC2626", "#2563EB", "#7C3AED"];

export function ClubsWorkspaceView({
    user,
    clubs,
    initialClubId,
    onClubsChanged,
    onOpenProfile
}: {
    user: User;
    clubs: Club[];
    initialClubId?: number | null;
    onClubsChanged: () => void;
    onOpenProfile: (userId: number) => void;
}) {
    const { toast } = useToast();
    const [selectedClubId, setSelectedClubId] = useState<number | null>(initialClubId || null);
    const [categoryFilter, setCategoryFilter] = useState<string>("All");
    const [proposeOpen, setProposeOpen] = useState(false);
    const [proposalName, setProposalName] = useState("");
    const [proposalDesc, setProposalDesc] = useState("");
    const [proposalCat, setProposalCat] = useState("Tech & Coding");
    const [proposalColor, setProposalColor] = useState("#5849E8");
    const [submittingProposal, setSubmittingProposal] = useState(false);

    // Detail workspace state
    const [detailClub, setDetailClub] = useState<Club | null>(null);
    const [members, setMembers] = useState<ClubMember[]>([]);
    const [pendingRequests, setPendingRequests] = useState<ClubJoinRequest[]>([]);
    const [channels, setChannels] = useState<ClubChannel[]>([]);
    const [clubPosts, setClubPosts] = useState<ClubPost[]>([]);
    const [detailLoading, setDetailLoading] = useState(false);
    const [activeSubTab, setActiveSubTab] = useState<"showcase" | "channels" | "members" | "settings">("showcase");

    // Channel chat state
    const [activeChannelId, setActiveChannelId] = useState<number | null>(null);
    const [channelMessages, setChannelMessages] = useState<ClubChannelMessage[]>([]);
    const [channelMsgText, setChannelMsgText] = useState("");
    const [sendingChannelMsg, setSendingChannelMsg] = useState(false);
    const [newChannelOpen, setNewChannelOpen] = useState(false);
    const [newChannelName, setNewChannelName] = useState("");
    const [newChannelDesc, setNewChannelDesc] = useState("");
    const [newChannelMode, setNewChannelMode] = useState<"all_members" | "creator_only">("all_members");

    // Showcase post composer state
    const [postCaption, setPostCaption] = useState("");
    const [postVisibility, setPostVisibility] = useState<"public" | "members">("public");
    const [postImage, setPostImage] = useState<File | null>(null);
    const [publishingPost, setPublishingPost] = useState(false);
    const [expandedCommentsPostId, setExpandedCommentsPostId] = useState<number | null>(null);
    const [commentsByPost, setCommentsByPost] = useState<Record<number, ClubPostComment[]>>({});
    const [commentDraft, setCommentDraft] = useState("");

    // Creator member search & add
    const [memberSearch, setMemberSearch] = useState("");
    const [memberHits, setMemberHits] = useState<GlobalSearchResult["people"]>([]);

    // Club settings edit state
    const [editName, setEditName] = useState("");
    const [editDesc, setEditDesc] = useState("");
    const [editCat, setEditCat] = useState("General");
    const [editColor, setEditColor] = useState("#5849E8");
    const [editMembersCanPost, setEditMembersCanPost] = useState(false);
    const [deleteClubConfirm, setDeleteClubConfirm] = useState(false);

    useEffect(() => {
        if (initialClubId) {
            setSelectedClubId(initialClubId);
        }
    }, [initialClubId]);

    const loadClubDetail = useCallback(async (clubId: number, background = false) => {
        if (!background) setDetailLoading(true);
        try {
            const [detailRes, postsRes] = await Promise.all([
                apiJson<{
                    club: Club;
                    members: ClubMember[];
                    pendingRequests: ClubJoinRequest[];
                    channels: ClubChannel[];
                }>(`/api/clubs/${clubId}`),
                apiJson<{ posts: ClubPost[] }>(`/api/clubs/${clubId}/posts`)
            ]);
            setDetailClub(detailRes.club);
            setMembers(detailRes.members || []);
            setPendingRequests(detailRes.pendingRequests || []);
            setChannels(detailRes.channels || []);
            setClubPosts(postsRes.posts || []);

            if (!background) {
                setEditName(detailRes.club.name);
                setEditDesc(detailRes.club.description || "");
                setEditCat(detailRes.club.category || "General");
                setEditColor(detailRes.club.accent_color || "#5849E8");
                setEditMembersCanPost(Boolean(detailRes.club.members_can_post));
            }

            if (detailRes.channels?.length) {
                setActiveChannelId(prev =>
                    detailRes.channels.some(c => c.id === prev) ? prev : detailRes.channels[0].id
                );
            } else {
                setActiveChannelId(null);
            }
        } catch (err) {
            if (!background) {
                toast((err as Error).message || "Unable to open club.", "error");
                setSelectedClubId(null);
            }
        } finally {
            if (!background) setDetailLoading(false);
        }
    }, [toast]);

    useEffect(() => {
        if (selectedClubId) {
            loadClubDetail(selectedClubId);
        } else {
            setDetailClub(null);
        }
    }, [selectedClubId, loadClubDetail]);

    const loadChannelMessages = useCallback(async (clubId: number, channelId: number) => {
        try {
            const data = await apiJson<{ messages: ClubChannelMessage[] }>(
                `/api/clubs/${clubId}/channels/${channelId}/messages`
            );
            setChannelMessages(data.messages || []);
        } catch {
            setChannelMessages([]);
        }
    }, []);

    useEffect(() => {
        if (selectedClubId && activeChannelId && detailClub?.joined) {
            loadChannelMessages(selectedClubId, activeChannelId);
        } else {
            setChannelMessages([]);
        }
    }, [selectedClubId, activeChannelId, detailClub?.joined, loadChannelMessages]);

    useEffect(() => {
        const update = (event: Event) => {
            if (!selectedClubId || !(event as CustomEvent<Set<LiveTopic>>).detail.has("clubs")) return;
            void loadClubDetail(selectedClubId, true);
            if (activeChannelId && detailClub?.joined) void loadChannelMessages(selectedClubId, activeChannelId);
        };
        window.addEventListener(LIVE_EVENT, update);
        return () => window.removeEventListener(LIVE_EVENT, update);
    }, [selectedClubId, activeChannelId, detailClub?.joined, loadClubDetail, loadChannelMessages]);

    useEffect(() => {
        const q = memberSearch.trim();
        if (q.length < 2) {
            setMemberHits([]);
            return;
        }
        const t = window.setTimeout(async () => {
            try {
                const res = await apiJson<GlobalSearchResult>(`/api/search?q=${encodeURIComponent(q)}`);
                setMemberHits(res.people || []);
            } catch {
                setMemberHits([]);
            }
        }, 200);
        return () => window.clearTimeout(t);
    }, [memberSearch]);

    const handleProposeClub = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!proposalName.trim()) {
            toast("Enter a club name.", "error");
            return;
        }
        setSubmittingProposal(true);
        try {
            const res = await apiJson<{ clubId: number; message?: string }>("/api/clubs", {
                method: "POST",
                body: {
                    name: proposalName.trim(),
                    description: proposalDesc.trim(),
                    category: proposalCat,
                    accent_color: proposalColor
                }
            });
            toast(res.message || "Club proposal submitted for admin approval.", "success");
            setProposeOpen(false);
            setProposalName("");
            setProposalDesc("");
            onClubsChanged();
        } catch (err) {
            toast((err as Error).message || "Could not submit club proposal.", "error");
        } finally {
            setSubmittingProposal(false);
        }
    };

    const handleToggleJoin = async (clubId: number) => {
        try {
            const res = await apiJson<{ status: string | null; joined: boolean }>(`/api/clubs/${clubId}/join`, {
                method: "POST"
            });
            if (res.status === "pending") {
                toast("Join request sent to the club creator.", "success");
            } else {
                toast("Membership / request removed.", "info");
            }
            onClubsChanged();
            if (selectedClubId === clubId) {
                loadClubDetail(clubId);
            }
        } catch (err) {
            toast((err as Error).message || "Could not update membership.", "error");
        }
    };

    const handleReviewRequest = async (targetUserId: number, action: "approve" | "decline") => {
        if (!selectedClubId) return;
        try {
            await apiJson(`/api/clubs/${selectedClubId}/requests/${targetUserId}`, {
                method: "POST",
                body: { action }
            });
            toast(action === "approve" ? "Member approved!" : "Request declined.", "success");
            onClubsChanged();
            loadClubDetail(selectedClubId);
        } catch (err) {
            toast((err as Error).message || "Could not process request.", "error");
        }
    };

    const handleDirectAddMember = async (targetUserId: number) => {
        if (!selectedClubId) return;
        try {
            await apiJson(`/api/clubs/${selectedClubId}/members`, {
                method: "POST",
                body: { userId: targetUserId }
            });
            toast("Student added to club!", "success");
            setMemberSearch("");
            setMemberHits([]);
            onClubsChanged();
            loadClubDetail(selectedClubId);
        } catch (err) {
            toast((err as Error).message || "Could not add student.", "error");
        }
    };

    const handleRemoveMember = async (targetUserId: number) => {
        if (!selectedClubId) return;
        try {
            await apiJson(`/api/clubs/${selectedClubId}/members/${targetUserId}`, { method: "DELETE" });
            toast("Member removed.", "info");
            onClubsChanged();
            loadClubDetail(selectedClubId);
        } catch (err) {
            toast((err as Error).message || "Could not remove member.", "error");
        }
    };

    const handleCreateChannel = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedClubId || !newChannelName.trim()) return;
        try {
            const res = await apiJson<{ channel: ClubChannel }>(`/api/clubs/${selectedClubId}/channels`, {
                method: "POST",
                body: {
                    name: newChannelName.trim(),
                    description: newChannelDesc.trim(),
                    posting_mode: newChannelMode
                }
            });
            toast("Sub-group created!", "success");
            setNewChannelOpen(false);
            setNewChannelName("");
            setNewChannelDesc("");
            await loadClubDetail(selectedClubId);
            setActiveChannelId(res.channel.id);
        } catch (err) {
            toast((err as Error).message || "Could not create sub-group.", "error");
        }
    };

    const handleDeleteChannel = async (channelId: number) => {
        if (!selectedClubId) return;
        try {
            await apiJson(`/api/clubs/${selectedClubId}/channels/${channelId}`, { method: "DELETE" });
            toast("Sub-group deleted.", "info");
            loadClubDetail(selectedClubId);
        } catch (err) {
            toast((err as Error).message || "Could not delete sub-group.", "error");
        }
    };

    const handleSendChannelMessage = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedClubId || !activeChannelId || !channelMsgText.trim()) return;
        setSendingChannelMsg(true);
        try {
            const res = await apiJson<{ message: ClubChannelMessage }>(
                `/api/clubs/${selectedClubId}/channels/${activeChannelId}/messages`,
                {
                    method: "POST",
                    body: { content: channelMsgText.trim() }
                }
            );
            setChannelMessages(prev => [...prev, res.message]);
            setChannelMsgText("");
        } catch (err) {
            toast((err as Error).message || "Could not send message.", "error");
        } finally {
            setSendingChannelMsg(false);
        }
    };

    const handlePublishClubPost = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedClubId) return;
        if (!postCaption.trim() && !postImage) {
            toast("Write a caption or attach a photo.", "error");
            return;
        }
        setPublishingPost(true);
        try {
            const formData = new FormData();
            formData.append("content", postCaption.trim());
            formData.append("visibility", postVisibility);
            if (postImage) formData.append("clubImage", postImage);

            const res = await apiJson<{ post: ClubPost }>(`/api/clubs/${selectedClubId}/posts`, {
                method: "POST",
                body: formData
            });
            setClubPosts(prev => [res.post, ...prev]);
            setPostCaption("");
            setPostImage(null);
            toast("Showcase post published!", "success");
        } catch (err) {
            toast((err as Error).message || "Could not publish showcase post.", "error");
        } finally {
            setPublishingPost(false);
        }
    };

    const handleLikeClubPost = async (postId: number) => {
        if (!selectedClubId) return;
        try {
            const res = await apiJson<{ liked: boolean; like_count: number }>(
                `/api/clubs/${selectedClubId}/posts/${postId}/like`,
                { method: "POST" }
            );
            setClubPosts(prev =>
                prev.map(p => (p.id === postId ? { ...p, liked_by_me: res.liked, like_count: res.like_count } : p))
            );
        } catch (err) {
            toast((err as Error).message || "Could not update like.", "error");
        }
    };

    const handleToggleComments = async (postId: number) => {
        if (!selectedClubId) return;
        if (expandedCommentsPostId === postId) {
            setExpandedCommentsPostId(null);
            return;
        }
        setExpandedCommentsPostId(postId);
        try {
            const res = await apiJson<{ comments: ClubPostComment[] }>(
                `/api/clubs/${selectedClubId}/posts/${postId}/comments`
            );
            setCommentsByPost(prev => ({ ...prev, [postId]: res.comments || [] }));
        } catch {
            // ignore
        }
    };

    const handleSendComment = async (postId: number) => {
        if (!selectedClubId || !commentDraft.trim()) return;
        try {
            const res = await apiJson<{ comment: ClubPostComment }>(
                `/api/clubs/${selectedClubId}/posts/${postId}/comments`,
                { method: "POST", body: { content: commentDraft.trim() } }
            );
            setCommentsByPost(prev => ({
                ...prev,
                [postId]: [...(prev[postId] || []), res.comment]
            }));
            setClubPosts(prev =>
                prev.map(p => (p.id === postId ? { ...p, comment_count: p.comment_count + 1 } : p))
            );
            setCommentDraft("");
        } catch (err) {
            toast((err as Error).message || "Could not post comment.", "error");
        }
    };

    const handleTogglePinPost = async (post: ClubPost) => {
        if (!selectedClubId) return;
        try {
            await apiJson(`/api/clubs/${selectedClubId}/posts/${post.id}`, {
                method: "PATCH",
                body: { pinned: !post.pinned }
            });
            loadClubDetail(selectedClubId);
        } catch (err) {
            toast((err as Error).message || "Could not update pin.", "error");
        }
    };

    const handleDeleteClubPost = async (postId: number) => {
        if (!selectedClubId) return;
        try {
            await apiJson(`/api/clubs/${selectedClubId}/posts/${postId}`, { method: "DELETE" });
            setClubPosts(prev => prev.filter(p => p.id !== postId));
            toast("Post deleted.", "info");
        } catch (err) {
            toast((err as Error).message || "Could not delete post.", "error");
        }
    };

    const handleSaveSettings = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedClubId) return;
        try {
            await apiJson(`/api/clubs/${selectedClubId}`, {
                method: "PATCH",
                body: {
                    name: editName.trim(),
                    description: editDesc.trim(),
                    category: editCat,
                    accent_color: editColor,
                    members_can_post: editMembersCanPost
                }
            });
            toast("Club settings saved.", "success");
            onClubsChanged();
            loadClubDetail(selectedClubId);
        } catch (err) {
            toast((err as Error).message || "Could not save settings.", "error");
        }
    };

    const handleDeleteClub = async () => {
        if (!selectedClubId) return;
        try {
            await apiJson(`/api/clubs/${selectedClubId}`, { method: "DELETE" });
            toast("Club deleted.", "info");
            setDeleteClubConfirm(false);
            setSelectedClubId(null);
            onClubsChanged();
        } catch (err) {
            toast((err as Error).message || "Could not delete club.", "error");
        }
    };

    /* =================================================
       CLUB DETAIL WORKSPACE VIEW
    ================================================= */
    if (selectedClubId && detailClub) {
        const isCreator = Boolean(detailClub.is_creator || detailClub.created_by === user.id);
        const isMember = Boolean(detailClub.joined || isCreator);
        const isApprovedClub = detailClub.status === "approved";
        const canPostShowcase = isApprovedClub && (isCreator || (isMember && Boolean(detailClub.members_can_post)));
        const activeChannel = channels.find(c => c.id === activeChannelId) || null;
        const canWriteChannel = activeChannel
            ? isApprovedClub && isMember && (activeChannel.posting_mode === "all_members" || isCreator)
            : false;

        return (
            <div className="space-y-4">
                {/* Club Header */}
                <div className="jis-card rounded-2xl overflow-hidden">
                    <div
                        className="h-20 w-full relative"
                        style={{
                            background: `linear-gradient(135deg, ${detailClub.accent_color || "#5849E8"}22, ${detailClub.accent_color || "#5849E8"}44)`
                        }}
                    >
                        <button
                            type="button"
                            onClick={() => setSelectedClubId(null)}
                            className="btn-press absolute top-3 left-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--bg-surface)]/90 backdrop-blur-sm border border-[var(--border-subtle)] text-xs font-semibold text-[var(--ink-primary)] cursor-pointer"
                        >
                            <ArrowLeft size={14} />
                            All Clubs
                        </button>
                    </div>
                    <div className="p-5 pt-0 -mt-7">
                        <div className="flex flex-wrap items-end justify-between gap-4">
                            <div className="flex items-end gap-3.5 min-w-0">
                                <div
                                    className="w-16 h-16 rounded-2xl border-4 border-[var(--bg-surface)] flex items-center justify-center text-white text-xl font-bold shadow-sm shrink-0"
                                    style={{ backgroundColor: detailClub.accent_color || "#5849E8" }}
                                >
                                    {detailClub.name.slice(0, 2).toUpperCase()}
                                </div>
                                <div className="min-w-0 pb-0.5">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <h1 className="font-display text-xl sm:text-2xl font-semibold text-[var(--ink-primary)] m-0 truncate">
                                            {detailClub.name}
                                        </h1>
                                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--accent-soft)] text-[var(--accent-ink)]">
                                            {detailClub.category || "General"}
                                        </span>
                                        {detailClub.status === "pending" && (
                                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400">
                                                <Clock size={11} /> Pending Admin Approval
                                            </span>
                                        )}
                                    </div>
                                    <p className="text-xs text-[var(--ink-muted)] mt-1 mb-0">
                                        Created by {detailClub.creator_name || "Student"} · {detailClub.member_count} approved {detailClub.member_count === 1 ? "member" : "members"}
                                    </p>
                                </div>
                            </div>

                            <div className="flex items-center gap-2">
                                {!isCreator && isApprovedClub && (
                                    <button
                                        type="button"
                                        onClick={() => handleToggleJoin(detailClub.id)}
                                        className={`btn-press min-h-[38px] px-4 rounded-xl text-xs font-semibold cursor-pointer ${
                                            detailClub.joined
                                                ? "border border-[var(--border-strong)] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]"
                                                : detailClub.my_membership_status === "pending"
                                                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                                    : "bg-[var(--accent-primary)] text-white hover:bg-[var(--accent-hover)]"
                                        }`}
                                    >
                                        {detailClub.joined
                                            ? "Leave Club"
                                            : detailClub.my_membership_status === "pending"
                                                ? "Request Sent · Cancel"
                                                : "Request to Join"}
                                    </button>
                                )}
                                {isCreator && (
                                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-ink)] text-xs font-semibold">
                                        <ShieldCheck size={14} /> Club Creator
                                    </span>
                                )}
                            </div>
                        </div>

                        {detailClub.description && (
                            <p className="text-sm text-[var(--ink-secondary)] mt-3 mb-0">{detailClub.description}</p>
                        )}

                        {/* Sub-navigation */}
                        <div className="flex items-center gap-1.5 mt-4 pt-3 border-t border-[var(--border-subtle)] overflow-x-auto no-scrollbar">
                            {[
                                { id: "showcase", label: `Showcase (${clubPosts.length})`, icon: Sparkles },
                                { id: "channels", label: `Sub-groups (${channels.length})`, icon: Hash },
                                {
                                    id: "members",
                                    label: `Members (${members.length})${isCreator && pendingRequests.length ? ` · ${pendingRequests.length} req` : ""}`,
                                    icon: Users
                                },
                                ...(isCreator ? [{ id: "settings", label: "Creator Settings", icon: Settings }] : [])
                            ].map(tab => {
                                const Icon = tab.icon;
                                const active = activeSubTab === tab.id;
                                return (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        onClick={() => setActiveSubTab(tab.id as typeof activeSubTab)}
                                        className={`btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold shrink-0 cursor-pointer ${
                                            active
                                                ? "bg-[var(--accent-primary)] text-white"
                                                : "text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                                        }`}
                                    >
                                        <Icon size={14} />
                                        {tab.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>

                {/* Tab 1: Showcase Posts (Instagram-channel style) */}
                {activeSubTab === "showcase" && (
                    <div className="space-y-4">
                        {canPostShowcase && (
                            <form onSubmit={handlePublishClubPost} className="jis-card rounded-2xl p-4 space-y-3">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-semibold text-[var(--ink-primary)]">
                                        Publish to Club Showcase
                                    </span>
                                    <select
                                        value={postVisibility}
                                        onChange={e => setPostVisibility(e.target.value as "public" | "members")}
                                        aria-label="Post visibility"
                                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--ink-primary)]"
                                    >
                                        <option value="public">Public (Visible to all students)</option>
                                        <option value="members">Members Only</option>
                                    </select>
                                </div>
                                <textarea
                                    rows={3}
                                    value={postCaption}
                                    onChange={e => setPostCaption(e.target.value)}
                                    placeholder="Share club highlights, event photos, or announcements…"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3.5 py-2.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:border-[var(--accent-primary)]"
                                />
                                {postImage && (
                                    <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-[var(--bg-subtle)] text-xs">
                                        <span className="truncate text-[var(--ink-primary)]">{postImage.name}</span>
                                        <button
                                            type="button"
                                            onClick={() => setPostImage(null)}
                                            className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                                        >
                                            <X size={14} />
                                        </button>
                                    </div>
                                )}
                                <div className="flex items-center justify-between gap-2">
                                    <label className="btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] cursor-pointer">
                                        <Camera size={14} />
                                        Add Photo
                                        <input
                                            type="file"
                                            accept="image/*"
                                            className="hidden"
                                            onChange={e => setPostImage(e.target.files?.[0] || null)}
                                        />
                                    </label>
                                    <button
                                        type="submit"
                                        disabled={publishingPost}
                                        className="btn-press px-4 py-2 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-60 cursor-pointer"
                                    >
                                        {publishingPost ? "Publishing…" : "Publish Post"}
                                    </button>
                                </div>
                            </form>
                        )}

                        {clubPosts.length === 0 ? (
                            <div className="jis-card rounded-2xl p-8 text-center">
                                <Sparkles size={22} className="mx-auto mb-2 text-[var(--ink-muted)]" />
                                <p className="text-sm font-medium text-[var(--ink-primary)] m-0">No showcase posts yet</p>
                                <p className="text-xs text-[var(--ink-muted)] mt-1 mb-0">
                                    {isCreator
                                        ? "Publish photos or updates above to welcome students to your club."
                                        : "Club highlights and public announcements will appear here."}
                                </p>
                            </div>
                        ) : (
                            clubPosts.map(post => (
                                <article key={post.id} className="jis-card rounded-2xl p-5 space-y-3">
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="flex items-center gap-2.5 min-w-0">
                                            <Avatar src={post.author_picture} name={post.author_name} size="sm" />
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                    <span className="text-sm font-semibold text-[var(--ink-primary)]">
                                                        {post.author_name}
                                                    </span>
                                                    {post.pinned && (
                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-ink)] text-[10px] font-semibold">
                                                            <Pin size={10} /> Pinned
                                                        </span>
                                                    )}
                                                    {post.visibility === "members" && (
                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-muted)] text-[10px] font-semibold">
                                                            <Lock size={10} /> Members
                                                        </span>
                                                    )}
                                                </div>
                                                <p className="text-xs text-[var(--ink-muted)] m-0">
                                                    {formatRelativeTime(post.created_at)}
                                                </p>
                                            </div>
                                        </div>
                                        {(isCreator || post.author_id === user.id) && (
                                            <div className="flex items-center gap-1">
                                                {isCreator && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleTogglePinPost(post)}
                                                        title={post.pinned ? "Unpin" : "Pin post"}
                                                        className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                                                    >
                                                        <Pin size={14} />
                                                    </button>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={() => handleDeleteClubPost(post.id)}
                                                    title="Delete post"
                                                    className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:bg-red-500/10 hover:text-red-500 cursor-pointer"
                                                >
                                                    <Trash2 size={14} />
                                                </button>
                                            </div>
                                        )}
                                    </div>

                                    {post.content && (
                                        <p className="text-[15px] leading-relaxed text-[var(--ink-primary)] whitespace-pre-wrap m-0">
                                            {post.content}
                                        </p>
                                    )}

                                    {post.image_url && (
                                        <div className="rounded-xl overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                                            <img
                                                src={post.image_url}
                                                alt="Club showcase"
                                                className="w-full max-h-[420px] object-cover block"
                                                loading="lazy"
                                            />
                                        </div>
                                    )}

                                    <div className="flex items-center gap-4 pt-2 border-t border-[var(--border-subtle)]">
                                        <button
                                            type="button"
                                            onClick={() => handleLikeClubPost(post.id)}
                                            className={`btn-press inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer ${
                                                post.liked_by_me ? "text-rose-500" : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                                            }`}
                                        >
                                            <Heart size={15} className={post.liked_by_me ? "fill-rose-500" : ""} />
                                            <span className="tabular-nums">{post.like_count}</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleToggleComments(post.id)}
                                            className="btn-press inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                                        >
                                            <MessageCircle size={15} />
                                            <span className="tabular-nums">{post.comment_count}</span>
                                        </button>
                                    </div>

                                    {expandedCommentsPostId === post.id && (
                                        <div className="pt-2 space-y-2.5 border-t border-[var(--border-subtle)]">
                                            {(commentsByPost[post.id] || []).map(c => (
                                                <div key={c.id} className="flex items-start gap-2 text-xs">
                                                    <Avatar src={c.profile_picture} name={c.full_name} size="xs" />
                                                    <div className="flex-1 rounded-xl bg-[var(--bg-subtle)] px-3 py-2">
                                                        <span className="font-semibold text-[var(--ink-primary)]">{c.full_name}</span>
                                                        <p className="text-[var(--ink-secondary)] m-0 mt-0.5">{c.content}</p>
                                                    </div>
                                                </div>
                                            ))}
                                            <div className="flex items-center gap-2">
                                                <input
                                                    type="text"
                                                    value={commentDraft}
                                                    onChange={e => setCommentDraft(e.target.value)}
                                                    placeholder="Write a comment…"
                                                    className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-xs text-[var(--ink-primary)]"
                                                />
                                                <button
                                                    type="button"
                                                    onClick={() => handleSendComment(post.id)}
                                                    className="btn-press px-3 py-2 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-semibold cursor-pointer"
                                                >
                                                    Reply
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </article>
                            ))
                        )}
                    </div>
                )}

                {/* Tab 2: Sub-Groups & Chats (WhatsApp-Community style) */}
                {activeSubTab === "channels" && (
                    !isApprovedClub || !isMember ? (
                        <div className="jis-card rounded-2xl p-8 text-center">
                            <Lock size={24} className="mx-auto mb-2 text-[var(--ink-muted)]" />
                            <h3 className="font-display text-base font-semibold text-[var(--ink-primary)] m-0">
                                Members-only Sub-groups
                            </h3>
                            <p className="text-xs text-[var(--ink-muted)] mt-1 mb-4 max-w-md mx-auto">
                                {detailClub.status === "pending"
                                    ? "Sub-groups open once an admin approves this club."
                                    : "Request to join this club. Once the club creator approves your request, you can chat in all sub-groups."}
                            </p>
                            {isApprovedClub && !isCreator && (
                                <button
                                    type="button"
                                    onClick={() => handleToggleJoin(detailClub.id)}
                                    className="btn-press px-4 py-2 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-semibold cursor-pointer"
                                >
                                    {detailClub.my_membership_status === "pending" ? "Request Sent · Cancel" : "Request to Join Club"}
                                </button>
                            )}
                        </div>
                    ) : (
                        <div className="jis-card rounded-2xl overflow-hidden grid md:grid-cols-[240px_minmax(0,1fr)] min-h-[440px]">
                            {/* Channels List */}
                            <div className="border-b md:border-b-0 md:border-r border-[var(--border-subtle)] p-3 bg-[var(--bg-subtle)]/40 flex flex-col gap-2">
                                <div className="flex items-center justify-between px-1">
                                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                                        Sub-groups
                                    </span>
                                    {isCreator && (
                                        <button
                                            type="button"
                                            onClick={() => setNewChannelOpen(true)}
                                            className="btn-press inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-ink)] text-[11px] font-semibold cursor-pointer"
                                        >
                                            <Plus size={12} /> New
                                        </button>
                                    )}
                                </div>
                                <div className="space-y-1">
                                    {channels.map(ch => {
                                        const selected = ch.id === activeChannelId;
                                        return (
                                            <div
                                                key={ch.id}
                                                className={`group flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 transition-colors ${
                                                    selected
                                                        ? "bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                                                        : "hover:bg-[var(--bg-subtle)] text-[var(--ink-primary)]"
                                                }`}
                                            >
                                                <button
                                                    type="button"
                                                    onClick={() => setActiveChannelId(ch.id)}
                                                    className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                                                >
                                                    {ch.posting_mode === "creator_only" ? (
                                                        <Megaphone size={14} className="shrink-0" />
                                                    ) : (
                                                        <Hash size={14} className="shrink-0" />
                                                    )}
                                                    <span className="text-xs font-semibold truncate">{ch.name}</span>
                                                </button>
                                                {isCreator && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleDeleteChannel(ch.id)}
                                                        aria-label={`Delete ${ch.name}`}
                                                        className="opacity-0 group-hover:opacity-100 p-1 rounded text-[var(--ink-muted)] hover:text-red-500 cursor-pointer"
                                                    >
                                                        <Trash2 size={12} />
                                                    </button>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Active Channel Chat */}
                            <div className="flex flex-col min-h-[380px]">
                                {activeChannel ? (
                                    <>
                                        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-2">
                                                    <span className="text-sm font-semibold text-[var(--ink-primary)] truncate">
                                                        {activeChannel.name}
                                                    </span>
                                                    {activeChannel.posting_mode === "creator_only" && (
                                                        <span className="px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-ink)] text-[10px] font-semibold">
                                                            Creator announcements
                                                        </span>
                                                    )}
                                                </div>
                                                {activeChannel.description && (
                                                    <p className="text-xs text-[var(--ink-muted)] m-0 truncate">
                                                        {activeChannel.description}
                                                    </p>
                                                )}
                                            </div>
                                        </div>

                                        <div className="flex-1 p-4 space-y-3 overflow-y-auto max-h-[340px]">
                                            {channelMessages.length === 0 ? (
                                                <p className="text-xs text-[var(--ink-muted)] text-center py-10 m-0">
                                                    No messages in #{activeChannel.name} yet.
                                                </p>
                                            ) : (
                                                channelMessages.map(msg => {
                                                    const mine = msg.sender_id === user.id;
                                                    return (
                                                        <div key={msg.id} className={`flex items-start gap-2.5 ${mine ? "flex-row-reverse" : ""}`}>
                                                            <Avatar src={msg.sender_picture} name={msg.sender_name} size="xs" />
                                                            <div
                                                                className={`max-w-[78%] rounded-2xl px-3.5 py-2 text-xs ${
                                                                    mine
                                                                        ? "bg-[var(--accent-primary)] text-white"
                                                                        : "bg-[var(--bg-subtle)] text-[var(--ink-primary)]"
                                                                }`}
                                                            >
                                                                <p className={`text-[11px] font-semibold m-0 mb-0.5 ${mine ? "text-white/80" : "text-[var(--ink-secondary)]"}`}>
                                                                    {msg.sender_name}
                                                                </p>
                                                                <p className="m-0 whitespace-pre-wrap break-words">{msg.content}</p>
                                                            </div>
                                                        </div>
                                                    );
                                                })
                                            )}
                                        </div>

                                        {canWriteChannel ? (
                                            <form
                                                onSubmit={handleSendChannelMessage}
                                                className="p-3 border-t border-[var(--border-subtle)] flex items-center gap-2"
                                            >
                                                <input
                                                    type="text"
                                                    value={channelMsgText}
                                                    onChange={e => setChannelMsgText(e.target.value)}
                                                    placeholder={`Message #${activeChannel.name}…`}
                                                    className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-3.5 py-2 text-sm text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-primary)]"
                                                />
                                                <button
                                                    type="submit"
                                                    disabled={sendingChannelMsg || !channelMsgText.trim()}
                                                    aria-label="Send sub-group message"
                                                    className="btn-press w-10 h-10 rounded-xl bg-[var(--accent-primary)] text-white inline-flex items-center justify-center disabled:opacity-50 cursor-pointer"
                                                >
                                                    <Send size={15} />
                                                </button>
                                            </form>
                                        ) : (
                                            <div className="px-4 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 text-xs text-[var(--ink-muted)] text-center">
                                                Only the club creator can post in this announcement sub-group.
                                            </div>
                                        )}
                                    </>
                                ) : (
                                    <div className="flex-1 flex items-center justify-center p-6 text-xs text-[var(--ink-muted)]">
                                        Select or create a sub-group to start chatting.
                                    </div>
                                )}
                            </div>
                        </div>
                    )
                )}

                {/* Tab 3: Members & Creator Approvals */}
                {activeSubTab === "members" && (
                    <div className="space-y-4">
                        {isCreator && isApprovedClub && (
                            <div className="jis-card rounded-2xl p-4 space-y-3">
                                <h3 className="font-display text-sm font-semibold text-[var(--ink-primary)] m-0">
                                    Add Approved Student Directly
                                </h3>
                                <input
                                    type="text"
                                    value={memberSearch}
                                    onChange={e => setMemberSearch(e.target.value)}
                                    placeholder="Search student by name or department…"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3.5 py-2 text-sm text-[var(--ink-primary)]"
                                />
                                {memberHits.length > 0 && (
                                    <div className="space-y-1.5 pt-1">
                                        {memberHits.map(p => (
                                            <div key={p.id} className="flex items-center justify-between gap-2 p-2 rounded-xl bg-[var(--bg-subtle)]/50">
                                                <div className="flex items-center gap-2.5 min-w-0">
                                                    <Avatar src={p.profile_picture} name={p.full_name} size="xs" />
                                                    <div className="min-w-0">
                                                        <p className="text-xs font-semibold text-[var(--ink-primary)] m-0 truncate">{p.full_name}</p>
                                                        <p className="text-[11px] text-[var(--ink-muted)] m-0 truncate">{p.department || p.course}</p>
                                                    </div>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => handleDirectAddMember(p.id)}
                                                    className="btn-press inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[var(--accent-primary)] text-white text-xs font-semibold cursor-pointer"
                                                >
                                                    <UserPlus size={12} /> Add
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {isCreator && pendingRequests.length > 0 && (
                            <div className="jis-card rounded-2xl p-4 space-y-3">
                                <h3 className="font-display text-sm font-semibold text-[var(--ink-primary)] m-0">
                                    Pending Join Requests ({pendingRequests.length})
                                </h3>
                                <div className="space-y-2.5">
                                    {pendingRequests.map(req => (
                                        <div key={req.id} className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[var(--bg-subtle)]/50">
                                            <button
                                                type="button"
                                                onClick={() => onOpenProfile(req.id)}
                                                className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
                                            >
                                                <Avatar src={req.profile_picture} name={req.full_name} size="sm" />
                                                <div className="min-w-0">
                                                    <p className="text-sm font-semibold text-[var(--ink-primary)] m-0 truncate">{req.full_name}</p>
                                                    <p className="text-xs text-[var(--ink-muted)] m-0 truncate">
                                                        {[req.department, req.course].filter(Boolean).join(" · ")}
                                                    </p>
                                                </div>
                                            </button>
                                            <div className="flex items-center gap-1.5 shrink-0">
                                                <button
                                                    type="button"
                                                    onClick={() => handleReviewRequest(req.id, "approve")}
                                                    className="btn-press inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-white text-xs font-semibold cursor-pointer"
                                                >
                                                    <Check size={13} /> Approve
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleReviewRequest(req.id, "decline")}
                                                    className="btn-press px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs font-semibold text-[var(--ink-secondary)] cursor-pointer"
                                                >
                                                    Decline
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        <div className="jis-card rounded-2xl p-4 space-y-3">
                            <h3 className="font-display text-sm font-semibold text-[var(--ink-primary)] m-0">
                                Approved Members ({members.length})
                            </h3>
                            <div className="divide-y divide-[var(--border-subtle)]">
                                {members.map(m => (
                                    <div key={m.id} className="py-2.5 flex items-center justify-between gap-3">
                                        <button
                                            type="button"
                                            onClick={() => onOpenProfile(m.id)}
                                            className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
                                        >
                                            <Avatar src={m.profile_picture} name={m.full_name} size="sm" />
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-2">
                                                    <span className="text-sm font-semibold text-[var(--ink-primary)] truncate">{m.full_name}</span>
                                                    {m.role === "creator" && (
                                                        <span className="px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-ink)] text-[10px] font-semibold">
                                                            Creator
                                                        </span>
                                                    )}
                                                </div>
                                                <p className="text-xs text-[var(--ink-muted)] m-0 truncate">
                                                    {[m.department, m.course].filter(Boolean).join(" · ") || "JIS University"}
                                                </p>
                                            </div>
                                        </button>
                                        {isCreator && m.role !== "creator" && (
                                            <button
                                                type="button"
                                                onClick={() => handleRemoveMember(m.id)}
                                                aria-label={`Remove ${m.full_name}`}
                                                className="btn-press inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs text-[var(--ink-secondary)] hover:text-red-500 cursor-pointer"
                                            >
                                                <UserMinus size={13} /> Remove
                                            </button>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                )}

                {/* Tab 4: Creator Settings */}
                {activeSubTab === "settings" && isCreator && (
                    <form onSubmit={handleSaveSettings} className="jis-card rounded-2xl p-5 space-y-4">
                        <h3 className="font-display text-base font-semibold text-[var(--ink-primary)] m-0">
                            Creator Club Controls
                        </h3>
                        <div className="grid sm:grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">Club Name</label>
                                <input
                                    type="text"
                                    value={editName}
                                    onChange={e => setEditName(e.target.value)}
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-sm text-[var(--ink-primary)]"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">Category</label>
                                <select
                                    value={editCat}
                                    onChange={e => setEditCat(e.target.value)}
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-sm text-[var(--ink-primary)]"
                                >
                                    {CLUB_CATEGORIES.map(cat => <option key={cat} value={cat}>{cat}</option>)}
                                </select>
                            </div>
                        </div>
                        <div>
                            <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">Description</label>
                            <textarea
                                rows={3}
                                value={editDesc}
                                onChange={e => setEditDesc(e.target.value)}
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-sm text-[var(--ink-primary)]"
                            />
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-4">
                            <div className="flex items-center gap-2">
                                <span className="text-xs font-semibold text-[var(--ink-secondary)]">Accent:</span>
                                {CLUB_COLORS.map(color => (
                                    <button
                                        key={color}
                                        type="button"
                                        onClick={() => setEditColor(color)}
                                        aria-label={`Accent ${color}`}
                                        className={`w-6 h-6 rounded-full cursor-pointer ${editColor === color ? "ring-2 ring-offset-2 ring-[var(--ink-primary)]" : ""}`}
                                        style={{ backgroundColor: color }}
                                    />
                                ))}
                            </div>
                            <label className="flex items-center gap-2 text-xs font-medium text-[var(--ink-primary)] cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={editMembersCanPost}
                                    onChange={e => setEditMembersCanPost(e.target.checked)}
                                    className="accent-[var(--accent-primary)]"
                                />
                                Allow approved members to publish Showcase posts
                            </label>
                        </div>
                        <div className="flex items-center justify-between pt-3 border-t border-[var(--border-subtle)]">
                            <button
                                type="button"
                                onClick={() => setDeleteClubConfirm(true)}
                                className="btn-press px-3.5 py-2 rounded-xl border border-red-500/30 text-xs font-semibold text-red-500 hover:bg-red-500/10 cursor-pointer"
                            >
                                Delete Club
                            </button>
                            <button
                                type="submit"
                                className="btn-press px-4 py-2 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-semibold hover:bg-[var(--accent-hover)] cursor-pointer"
                            >
                                Save Settings
                            </button>
                        </div>
                    </form>
                )}

                {/* Create Sub-group Modal */}
                <ModalDialog
                    open={newChannelOpen}
                    onOpenChange={setNewChannelOpen}
                    title="Create Club Sub-group"
                    description="Only approved club members can see and join sub-groups inside your community."
                    maxWidth="max-w-[460px]"
                >
                    <form onSubmit={handleCreateChannel} className="space-y-3">
                        <div>
                            <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">Sub-group Name</label>
                            <input
                                type="text"
                                required
                                value={newChannelName}
                                onChange={e => setNewChannelName(e.target.value)}
                                placeholder="e.g. Robotics Build Team"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-sm text-[var(--ink-primary)]"
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">Description</label>
                            <input
                                type="text"
                                value={newChannelDesc}
                                onChange={e => setNewChannelDesc(e.target.value)}
                                placeholder="What is this sub-group for?"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-sm text-[var(--ink-primary)]"
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">Who can post?</label>
                            <select
                                value={newChannelMode}
                                onChange={e => setNewChannelMode(e.target.value as "all_members" | "creator_only")}
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-sm text-[var(--ink-primary)]"
                            >
                                <option value="all_members">All approved club members (Group Chat)</option>
                                <option value="creator_only">Club creator only (Announcements)</option>
                            </select>
                        </div>
                        <div className="flex justify-end gap-2 pt-2">
                            <button
                                type="button"
                                onClick={() => setNewChannelOpen(false)}
                                className="px-4 py-2 rounded-xl border border-[var(--border-subtle)] text-xs font-semibold text-[var(--ink-secondary)] cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="px-4 py-2 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-semibold cursor-pointer"
                            >
                                Create Sub-group
                            </button>
                        </div>
                    </form>
                </ModalDialog>

                <ConfirmDialog
                    open={deleteClubConfirm}
                    onOpenChange={setDeleteClubConfirm}
                    title="Delete this club?"
                    message="All sub-groups, showcase posts, and member records for this club will be permanently removed."
                    confirmLabel="Delete Club"
                    danger
                    onConfirm={handleDeleteClub}
                />
            </div>
        );
    }

    if (selectedClubId && detailLoading) {
        return (
            <div className="jis-card rounded-2xl p-10 text-center text-sm text-[var(--ink-muted)]">
                Loading club workspace…
            </div>
        );
    }

    /* =================================================
       CLUB DIRECTORY VIEW
    ================================================= */
    const myProposals = clubs.filter(c => c.status !== "approved" && c.created_by === user.id);
    const approvedClubs = clubs.filter(
        c => c.status === "approved" && (categoryFilter === "All" || (c.category || "General") === categoryFilter)
    );

    return (
        <div className="space-y-5">
            <div className="jis-card rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-[-0.025em] text-[var(--ink-primary)] m-0">
                        Clubs & Communities
                    </h1>
                    <p className="text-sm text-[var(--ink-secondary)] mt-1 mb-0">
                        Join admin-approved student clubs, chat inside member sub-groups, and follow public club showcases.
                    </p>
                </div>
                <button
                    type="button"
                    onClick={() => setProposeOpen(true)}
                    className="btn-press inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--accent-primary)] text-white text-sm font-semibold hover:bg-[var(--accent-hover)] cursor-pointer"
                >
                    <Plus size={16} />
                    Propose Club
                </button>
            </div>

            {/* Creator's Pending Proposals */}
            {myProposals.length > 0 && (
                <div className="jis-card rounded-2xl p-4 space-y-2.5">
                    <h2 className="font-display text-sm font-semibold text-[var(--ink-primary)] m-0">
                        Your Club Proposals
                    </h2>
                    <div className="space-y-2">
                        {myProposals.map(c => (
                            <div key={c.id} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--bg-subtle)]/60">
                                <div className="min-w-0">
                                    <p className="text-sm font-semibold text-[var(--ink-primary)] m-0 truncate">{c.name}</p>
                                    <p className="text-xs text-[var(--ink-muted)] m-0">
                                        {c.status === "pending"
                                            ? "Waiting for campus admin approval before appearing publicly."
                                            : "Proposal declined by campus admin."}
                                    </p>
                                </div>
                                <span
                                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 ${
                                        c.status === "pending"
                                            ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                                            : "bg-red-500/15 text-red-500"
                                    }`}
                                >
                                    {c.status === "pending" ? "Pending Review" : "Declined"}
                                </span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Category Filters */}
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                {["All", ...CLUB_CATEGORIES].map(cat => (
                    <button
                        key={cat}
                        type="button"
                        onClick={() => setCategoryFilter(cat)}
                        className={`btn-press px-3.5 py-1.5 rounded-full text-xs font-semibold shrink-0 cursor-pointer ${
                            categoryFilter === cat
                                ? "bg-[var(--accent-primary)] text-white"
                                : "bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                    >
                        {cat}
                    </button>
                ))}
            </div>

            {approvedClubs.length === 0 ? (
                <div className="jis-card rounded-2xl p-10 text-center">
                    <Sparkles size={24} className="mx-auto mb-2 text-[var(--ink-muted)]" />
                    <p className="text-sm font-semibold text-[var(--ink-primary)] m-0">No approved clubs in this category yet</p>
                    <p className="text-xs text-[var(--ink-muted)] mt-1 mb-0">Propose a new club and an admin will review it.</p>
                </div>
            ) : (
                <div className="grid sm:grid-cols-2 gap-4">
                    {approvedClubs.map(club => {
                        const isCreator = Boolean(club.is_creator || club.created_by === user.id);
                        return (
                            <div key={club.id} className="jis-card rounded-2xl p-5 flex flex-col justify-between gap-4 min-w-0">
                                <div>
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="flex items-center gap-3 min-w-0">
                                            <span
                                                className="w-11 h-11 rounded-2xl flex items-center justify-center text-white text-sm font-bold shrink-0"
                                                style={{ backgroundColor: club.accent_color || "#5849E8" }}
                                            >
                                                {club.name.slice(0, 2).toUpperCase()}
                                            </span>
                                            <div className="min-w-0">
                                                <button
                                                    type="button"
                                                    onClick={() => setSelectedClubId(club.id)}
                                                    className="text-left font-display text-base font-semibold text-[var(--ink-primary)] hover:text-[var(--accent-primary)] truncate block max-w-full cursor-pointer"
                                                >
                                                    {club.name}
                                                </button>
                                                <p className="text-xs text-[var(--ink-muted)] m-0">
                                                    {club.category || "General"} · by {club.creator_name || "Student"}
                                                </p>
                                            </div>
                                        </div>
                                        {isCreator && Boolean(club.pending_request_count) && (
                                            <span className="px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-ink)] text-[11px] font-semibold shrink-0">
                                                {club.pending_request_count} req
                                            </span>
                                        )}
                                    </div>
                                    {club.description && (
                                        <p className="text-sm text-[var(--ink-secondary)] mt-3 mb-0 line-clamp-2">
                                            {club.description}
                                        </p>
                                    )}
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
                                    <div className="flex items-center gap-3 text-xs text-[var(--ink-muted)] tabular-nums">
                                        <span>{club.member_count} members</span>
                                        <span>·</span>
                                        <span>{club.channel_count || 0} sub-groups</span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        {!isCreator && !club.joined && (
                                            <button
                                                type="button"
                                                onClick={() => handleToggleJoin(club.id)}
                                                className={`btn-press px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                                                    club.my_membership_status === "pending"
                                                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                                        : "bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                                                }`}
                                            >
                                                {club.my_membership_status === "pending" ? "Pending" : "Request Join"}
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => setSelectedClubId(club.id)}
                                            className="btn-press px-3.5 py-1.5 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-semibold hover:bg-[var(--accent-hover)] cursor-pointer"
                                        >
                                            {isCreator ? "Manage" : club.joined ? "Open Hub" : "Preview"}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* Propose Club Modal */}
            <ModalDialog
                open={proposeOpen}
                onOpenChange={setProposeOpen}
                title="Propose a Campus Club"
                description="Your club will be reviewed by Unisphere admins. Once approved, you can manage members, sub-group chats, and showcase posts."
                maxWidth="max-w-[480px]"
            >
                <form onSubmit={handleProposeClub} className="space-y-3.5">
                    <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">Club Name</label>
                        <input
                            type="text"
                            required
                            value={proposalName}
                            onChange={e => setProposalName(e.target.value)}
                            placeholder="e.g. JIS Robotics & AI Guild"
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3.5 py-2 text-sm text-[var(--ink-primary)]"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">Category</label>
                        <select
                            value={proposalCat}
                            onChange={e => setProposalCat(e.target.value)}
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3.5 py-2 text-sm text-[var(--ink-primary)]"
                        >
                            {CLUB_CATEGORIES.map(cat => <option key={cat} value={cat}>{cat}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">Description</label>
                        <textarea
                            rows={3}
                            value={proposalDesc}
                            onChange={e => setProposalDesc(e.target.value)}
                            placeholder="What will students build, share, or organize in this club?"
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3.5 py-2 text-sm text-[var(--ink-primary)]"
                        />
                    </div>
                    <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-[var(--ink-secondary)]">Club Accent:</span>
                        {CLUB_COLORS.map(c => (
                            <button
                                key={c}
                                type="button"
                                onClick={() => setProposalColor(c)}
                                aria-label={`Color ${c}`}
                                className={`w-6 h-6 rounded-full cursor-pointer ${proposalColor === c ? "ring-2 ring-offset-2 ring-[var(--ink-primary)]" : ""}`}
                                style={{ backgroundColor: c }}
                            />
                        ))}
                    </div>
                    <div className="flex justify-end gap-2 pt-2">
                        <button
                            type="button"
                            onClick={() => setProposeOpen(false)}
                            className="px-4 py-2 rounded-xl border border-[var(--border-subtle)] text-xs font-semibold text-[var(--ink-secondary)] cursor-pointer"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={submittingProposal}
                            className="px-4 py-2 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
                        >
                            {submittingProposal ? "Submitting…" : "Submit for Approval"}
                        </button>
                    </div>
                </form>
            </ModalDialog>
        </div>
    );
}
