import React, { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { motion } from "motion/react";
import {
    Bookmark,
    Download,
    FileText,
    Heart,
    Link2,
    MessageCircle,
    MoreHorizontal,
    Pencil,
    Send,
    Trash2,
    X
} from "lucide-react";
import { apiJson, formatFileSize, formatRelativeTime } from "../../lib/api";
import type { Liker, Post, PostComment, User } from "../../lib/types";
import { Avatar, Badge, useToast } from "../ui";
import { LIVE_EVENT, type LiveTopic } from "../../lib/useLiveUpdates";

interface Props {
    post: Post;
    user: User;
    highlighted?: boolean;
    onOpenProfile: (userId: number) => void;
    onPatchPost: (postId: number, patch: Partial<Post>) => void;
    onDeletePost: (postId: number) => void;
    onOpenLikers: (likes: Liker[]) => void;
    onAskConfirm: (opts: { title: string; message: string; confirmLabel: string; danger: boolean; onConfirm: () => void }) => void;
}

export function PostCard({
    post,
    user,
    highlighted = false,
    onOpenProfile,
    onPatchPost,
    onDeletePost,
    onOpenLikers,
    onAskConfirm
}: Props) {
    const { toast } = useToast();
    const isOwner = post.user_id === user.id;

    const [menuOpen, setMenuOpen] = useState(false);
    const [editing, setEditing] = useState(false);
    const [editText, setEditText] = useState(post.content);
    const [editSubject, setEditSubject] = useState(post.study_subject || "");
    const [savingEdit, setSavingEdit] = useState(false);
    const [lightboxOpen, setLightboxOpen] = useState(false);

    const [commentsOpen, setCommentsOpen] = useState(false);
    const [comments, setComments] = useState<PostComment[]>([]);
    const [loadingComments, setLoadingComments] = useState(false);
    const [commentText, setCommentText] = useState("");
    const [sendingComment, setSendingComment] = useState(false);
    const updatingLike = useRef(false);
    const updatingSave = useRef(false);

    useEffect(() => {
        if (!commentsOpen) return;
        const refresh = (event: Event) => {
            if (!(event as CustomEvent<Set<LiveTopic>>).detail.has("feed")) return;
            apiJson<{ comments: PostComment[] }>(`/api/posts/${post.id}/comments`)
                .then(result => setComments(result.comments || []))
                .catch(() => {});
        };
        window.addEventListener(LIVE_EVENT, refresh);
        return () => window.removeEventListener(LIVE_EVENT, refresh);
    }, [commentsOpen, post.id]);

    const handleLike = async () => {
        if (updatingLike.current) return;
        updatingLike.current = true;
        const nextLiked = !post.liked_by_me;
        const nextCount = Math.max(0, post.like_count + (nextLiked ? 1 : -1));
        onPatchPost(post.id, { liked_by_me: nextLiked, like_count: nextCount });
        try {
            const res = await apiJson<{ liked: boolean; like_count: number }>(`/api/posts/${post.id}/like`, {
                method: "POST"
            });
            onPatchPost(post.id, { liked_by_me: res.liked, like_count: res.like_count });
        } catch {
            onPatchPost(post.id, { liked_by_me: post.liked_by_me, like_count: post.like_count });
        } finally {
            updatingLike.current = false;
        }
    };

    const handleSave = async () => {
        if (updatingSave.current) return;
        updatingSave.current = true;
        const nextSaved = !post.saved_by_me;
        onPatchPost(post.id, { saved_by_me: nextSaved });
        try {
            const res = await apiJson<{ saved: boolean }>(`/api/posts/${post.id}/save`, { method: "POST" });
            onPatchPost(post.id, { saved_by_me: res.saved });
            toast(res.saved ? "Saved to your bookmarks." : "Removed from saved.", "info");
        } catch {
            onPatchPost(post.id, { saved_by_me: post.saved_by_me });
        } finally {
            updatingSave.current = false;
        }
    };

    const handleShare = async () => {
        const url = `${window.location.origin}/campus.html#post-${post.id}`;
        try {
            await navigator.clipboard.writeText(url);
            toast("Post link copied!", "success");
        } catch {
            toast("Link ready to share.", "info");
        }
        try {
            const res = await apiJson<{ share_count: number }>(`/api/posts/${post.id}/share`, { method: "POST" });
            onPatchPost(post.id, { share_count: res.share_count });
        } catch {
            // ignore
        }
    };

    const toggleComments = async () => {
        const next = !commentsOpen;
        setCommentsOpen(next);
        if (next && comments.length === 0) {
            setLoadingComments(true);
            try {
                const res = await apiJson<{ comments: PostComment[] }>(`/api/posts/${post.id}/comments`);
                setComments(res.comments || []);
            } catch {
                // ignore
            } finally {
                setLoadingComments(false);
            }
        }
    };

    const submitComment = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!commentText.trim()) return;
        setSendingComment(true);
        try {
            const res = await apiJson<{ comment: PostComment }>(`/api/posts/${post.id}/comments`, {
                method: "POST",
                body: { content: commentText.trim() }
            });
            setComments(prev => [...prev, res.comment]);
            onPatchPost(post.id, { comment_count: post.comment_count + 1 });
            setCommentText("");
        } catch (err) {
            toast((err as Error).message || "Could not add comment.", "error");
        } finally {
            setSendingComment(false);
        }
    };

    const saveEdit = async () => {
        if (!editText.trim()) return;
        setSavingEdit(true);
        try {
            await apiJson(`/api/posts/${post.id}`, {
                method: "PATCH",
                body: { content: editText.trim(), studySubject: editSubject.trim() || undefined }
            });
            onPatchPost(post.id, {
                content: editText.trim(),
                study_subject: editSubject.trim() || null,
                edited_at: new Date().toISOString()
            });
            setEditing(false);
            toast("Post updated.", "success");
        } catch (err) {
            toast((err as Error).message || "Could not update post.", "error");
        } finally {
            setSavingEdit(false);
        }
    };

    const viewLikes = async () => {
        if (post.like_count === 0) return;
        try {
            const res = await apiJson<{ likes: Liker[] }>(`/api/posts/${post.id}/likes`);
            onOpenLikers(res.likes || []);
        } catch {
            // ignore
        }
    };

    return (
        <article
            id={`post-${post.id}`}
            className={`jis-card jis-card-interactive rounded-2xl p-5 ${
                highlighted ? "ring-2 ring-[var(--accent-primary)]" : ""
            }`}
        >
            {/* Header */}
            <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                    <button type="button" onClick={() => onOpenProfile(post.user_id)} className="shrink-0 cursor-pointer">
                        <Avatar src={post.profile_picture} name={post.full_name} size="md" />
                    </button>
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                            <button
                                type="button"
                                onClick={() => onOpenProfile(post.user_id)}
                                className="text-[15px] font-semibold text-[var(--ink-primary)] hover:text-[var(--accent-primary)] truncate cursor-pointer"
                            >
                                {post.full_name || "JIS Student"}
                            </button>
                            {post.post_type === "announcement" && <Badge tone="indigo">Announcement</Badge>}
                            {post.post_type === "study" && (
                                <Badge tone="amber">{post.study_subject || "Case Study"}</Badge>
                            )}
                        </div>
                        <p className="text-[12px] text-[var(--ink-muted)] m-0 mt-0.5 truncate">
                            {[post.department, post.course, formatRelativeTime(post.created_at)].filter(Boolean).join(" · ")}
                            {post.edited_at ? " · Edited" : ""}
                        </p>
                    </div>
                </div>

                {/* Contextual Menu */}
                <div className="relative shrink-0">
                    <button
                        type="button"
                        onClick={() => setMenuOpen(m => !m)}
                        aria-label="Post options"
                        className="btn-press w-8 h-8 rounded-xl text-[var(--ink-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] inline-flex items-center justify-center cursor-pointer"
                    >
                        <MoreHorizontal size={17} />
                    </button>
                    {menuOpen && (
                        <div
                            onMouseLeave={() => setMenuOpen(false)}
                            className="absolute right-0 top-9 w-44 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-float)] p-1.5 z-20"
                        >
                            <button
                                type="button"
                                onClick={() => { setMenuOpen(false); handleShare(); }}
                                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                            >
                                <Link2 size={14} /> Copy link
                            </button>
                            <button
                                type="button"
                                onClick={() => { setMenuOpen(false); handleSave(); }}
                                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                            >
                                <Bookmark size={14} /> {post.saved_by_me ? "Unsave post" : "Save post"}
                            </button>
                            {isOwner && (
                                <>
                                    <button
                                        type="button"
                                        onClick={() => { setMenuOpen(false); setEditing(true); }}
                                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                                    >
                                        <Pencil size={14} /> Edit post
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setMenuOpen(false);
                                            onAskConfirm({
                                                title: "Delete this post?",
                                                message: "This post and its comments will be permanently deleted.",
                                                confirmLabel: "Delete",
                                                danger: true,
                                                onConfirm: () => onDeletePost(post.id)
                                            });
                                        }}
                                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-red-500 hover:bg-red-500/10 cursor-pointer"
                                    >
                                        <Trash2 size={14} /> Delete post
                                    </button>
                                </>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {/* Body */}
            <div className="mt-3.5 space-y-3">
                {editing ? (
                    <div className="space-y-2.5">
                        {post.post_type === "study" && (
                            <input
                                type="text"
                                value={editSubject}
                                onChange={e => setEditSubject(e.target.value)}
                                placeholder="Subject / course code"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-xs text-[var(--ink-primary)]"
                            />
                        )}
                        <textarea
                            rows={3}
                            value={editText}
                            onChange={e => setEditText(e.target.value)}
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-[15px] text-[var(--ink-primary)]"
                        />
                        <div className="flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setEditing(false)}
                                className="px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] text-xs font-semibold text-[var(--ink-secondary)] cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={savingEdit}
                                onClick={saveEdit}
                                className="px-3.5 py-1.5 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-semibold cursor-pointer"
                            >
                                {savingEdit ? "Saving…" : "Save"}
                            </button>
                        </div>
                    </div>
                ) : (
                    post.content && (
                        <p className="text-[15.5px] leading-[1.6] text-[var(--ink-primary)] whitespace-pre-wrap break-words m-0">
                            {post.content}
                        </p>
                    )
                )}

                {post.image_url && (
                    <button
                        type="button"
                        onClick={() => setLightboxOpen(true)}
                        className="block w-full rounded-xl overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-subtle)] cursor-zoom-in"
                    >
                        <img
                            src={post.image_url}
                            alt="Post attachment"
                            loading="lazy"
                            className="w-full max-h-[460px] object-cover block"
                        />
                    </button>
                )}

                {post.video_url && (
                    <div className="rounded-xl overflow-hidden border border-[var(--border-subtle)] bg-black">
                        <video src={post.video_url} controls className="w-full max-h-[440px]" />
                    </div>
                )}

                {post.attachment_url && (
                    <a
                        href={post.attachment_url}
                        download={post.attachment_name || true}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 hover:bg-[var(--bg-subtle)] px-3.5 py-2.5 no-underline transition-colors"
                    >
                        <div className="flex items-center gap-2.5 min-w-0">
                            <FileText size={18} className="text-[var(--accent-primary)] shrink-0" />
                            <div className="min-w-0">
                                <p className="text-xs font-semibold text-[var(--ink-primary)] m-0 truncate">
                                    {post.attachment_name || "Study attachment"}
                                </p>
                                {post.attachment_size ? (
                                    <p className="text-[11px] text-[var(--ink-muted)] m-0">
                                        {formatFileSize(post.attachment_size)}
                                    </p>
                                ) : null}
                            </div>
                        </div>
                        <Download size={15} className="text-[var(--ink-secondary)] shrink-0" />
                    </a>
                )}
            </div>

            {/* Engagement Summary */}
            {(post.like_count > 0 || post.comment_count > 0 || (post.share_count || 0) > 0) && (
                <div className="flex items-center justify-between gap-2 mt-3.5 pt-2.5 border-t border-[var(--border-subtle)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                    <button
                        type="button"
                        onClick={viewLikes}
                        className="hover:underline cursor-pointer"
                    >
                        {post.like_count} {post.like_count === 1 ? "Like" : "Likes"}
                    </button>
                    <div className="flex items-center gap-3">
                        <button type="button" onClick={toggleComments} className="hover:underline cursor-pointer">
                            {post.comment_count} {post.comment_count === 1 ? "Comment" : "Comments"}
                        </button>
                        {(post.share_count || 0) > 0 && (
                            <span>{post.share_count} {post.share_count === 1 ? "Share" : "Shares"}</span>
                        )}
                    </div>
                </div>
            )}

            {/* Action Bar */}
            <div className="flex items-center justify-between gap-1 mt-2.5 pt-2.5 border-t border-[var(--border-subtle)]">
                <div className="flex items-center gap-1">
                    <button
                        type="button"
                        onClick={handleLike}
                        className={`btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                            post.liked_by_me
                                ? "bg-[var(--college-coral-soft)] text-[var(--college-coral)]"
                                : "text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                        }`}
                    >
                        <motion.span
                            key={post.liked_by_me ? "liked" : "unliked"}
                            initial={post.liked_by_me ? { scale: 0.75 } : false}
                            animate={{ scale: post.liked_by_me ? [1, 1.32, 0.92, 1] : 1 }}
                            transition={{ duration: 0.3, ease: "easeOut" }}
                            className="inline-flex items-center"
                        >
                            <Heart size={15} strokeWidth={2} className={post.liked_by_me ? "fill-current" : ""} />
                        </motion.span>
                        <span>{post.liked_by_me ? "Liked" : "Like"}</span>
                    </button>
                    <button
                        type="button"
                        onClick={toggleComments}
                        className="btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                        <MessageCircle size={15} strokeWidth={1.75} />
                        <span>Comment</span>
                    </button>
                    <button
                        type="button"
                        onClick={handleShare}
                        className="btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                        <Send size={14} strokeWidth={1.75} />
                        <span className="hidden sm:inline">Share</span>
                    </button>
                </div>

                <button
                    type="button"
                    onClick={handleSave}
                    aria-label={post.saved_by_me ? "Unsave post" : "Save post"}
                    className={`btn-press p-2 rounded-xl cursor-pointer ${
                        post.saved_by_me
                            ? "text-[var(--accent-primary)] bg-[var(--accent-soft)]"
                            : "text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                    }`}
                >
                    <motion.span
                        key={post.saved_by_me ? "saved" : "unsaved"}
                        initial={post.saved_by_me ? { scale: 0.8 } : false}
                        animate={{ scale: post.saved_by_me ? [1, 1.25, 1] : 1 }}
                        transition={{ duration: 0.25 }}
                        className="inline-flex items-center"
                    >
                        <Bookmark size={15} strokeWidth={1.85} className={post.saved_by_me ? "fill-current" : ""} />
                    </motion.span>
                </button>
            </div>

            {/* Expanded Comments */}
            {commentsOpen && (
                <div className="mt-3 pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
                    {loadingComments ? (
                        <p className="text-xs text-[var(--ink-muted)] m-0">Loading comments…</p>
                    ) : comments.length === 0 ? (
                        <p className="text-xs text-[var(--ink-muted)] m-0">Be the first to comment.</p>
                    ) : (
                        <div className="space-y-2">
                            {comments.map(c => (
                                <div key={c.id} className="flex items-start gap-2">
                                    <button type="button" onClick={() => onOpenProfile(c.user_id)} className="shrink-0 cursor-pointer">
                                        <Avatar src={c.profile_picture} name={c.full_name} size="xs" />
                                    </button>
                                    <div className="flex-1 rounded-xl bg-[var(--bg-subtle)]/75 px-3 py-2 text-xs">
                                        <div className="flex items-center justify-between gap-2">
                                            <button
                                                type="button"
                                                onClick={() => onOpenProfile(c.user_id)}
                                                className="font-semibold text-[var(--ink-primary)] hover:underline cursor-pointer"
                                            >
                                                {c.full_name}
                                            </button>
                                            <span className="text-[10px] text-[var(--ink-muted)]">
                                                {formatRelativeTime(c.created_at)}
                                            </span>
                                        </div>
                                        <p className="text-[var(--ink-secondary)] m-0 mt-0.5 whitespace-pre-wrap">{c.content}</p>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    <form onSubmit={submitComment} className="flex items-center gap-2 pt-1">
                        <Avatar src={user.profilePicture} name={user.fullName} size="xs" />
                        <input
                            type="text"
                            value={commentText}
                            onChange={e => setCommentText(e.target.value)}
                            placeholder="Write a comment…"
                            className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-xs text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-primary)]"
                        />
                        <button
                            type="submit"
                            disabled={sendingComment || !commentText.trim()}
                            className="btn-press px-3 py-2 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                        >
                            Reply
                        </button>
                    </form>
                </div>
            )}

            {/* Lightbox */}
            {post.image_url && (
                <Dialog.Root open={lightboxOpen} onOpenChange={setLightboxOpen}>
                    <Dialog.Portal>
                        <Dialog.Overlay className="fixed inset-0 z-[130] bg-black/90 backdrop-blur-sm" />
                        <Dialog.Content
                            aria-label="Image preview"
                            className="fixed inset-0 z-[131] flex items-center justify-center p-4"
                        >
                            <Dialog.Title className="sr-only">Post Image Preview</Dialog.Title>
                            <Dialog.Description className="sr-only">Expanded post attachment image</Dialog.Description>
                            <button
                                type="button"
                                onClick={() => setLightboxOpen(false)}
                                aria-label="Close preview"
                                className="fixed top-4 right-4 p-2.5 rounded-full bg-white/15 text-white hover:bg-white/25 cursor-pointer"
                            >
                                <X size={20} />
                            </button>
                            <img
                                src={post.image_url}
                                alt="Expanded post attachment"
                                className="max-w-full max-h-[88dvh] rounded-xl object-contain"
                            />
                        </Dialog.Content>
                    </Dialog.Portal>
                </Dialog.Root>
            )}
        </article>
    );
}
