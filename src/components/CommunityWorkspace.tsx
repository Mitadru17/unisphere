import React, { useCallback, useEffect, useRef, useState } from "react";
import { useLiveUpdates } from "../lib/useLiveUpdates";
import * as Dialog from "@radix-ui/react-dialog";
import { motion } from "motion/react";
import {
    Bell,
    BookmarkSimple,
    CalendarBlank,
    Check,
    Clock,
    Compass,
    FileText,
    GearSix,
    Image as ImageIcon,
    MapPin,
    Plus,
    PlusCircle,
    ShieldCheck,
    ShoppingBag,
    SignOut,
    SquaresFour,
    Tag,
    User as UserIcon,
    Users,
    UsersThree,
    VideoCamera,
    X
} from "@phosphor-icons/react";
import {
    api,
    formatEventDateParts,
    formatRelativeTime,
    formatTime12,
    getTwoLetterInitials,
    parseEventLocalDate,
    prefersReducedMotion
} from "../lib/api";
import { MessageCircle } from "lucide-react";
import type {
    BlockedUser,
    CampusEvent,
    CampusFile,
    Club,
    Conversation,
    FeedFilter,
    Liker,
    LostFoundItem,
    MarketplaceListing,
    MediaItem,
    NotificationItem,
    PersonSummary,
    Post,
    PublicProfile,
    StoryGroup,
    User
} from "../lib/types";
import { Avatar, Badge, ConfirmDialog, ModalDialog, useToast } from "./ui";
import { DashboardHeader } from "./dashboard/DashboardHeader";
import { LeftSidebar, type DashboardView } from "./dashboard/LeftSidebar";
import { StoriesStrip } from "./dashboard/StoriesStrip";
import { PostComposer } from "./dashboard/PostComposer";
import { PostCard } from "./dashboard/PostCard";
import { CampusPulseRail } from "./dashboard/CampusPulseRail";
import { ExploreView } from "./dashboard/ExploreView";
import { ClubsWorkspaceView } from "./dashboard/ClubsWorkspaceView";
import { CommandPalette } from "./dashboard/CommandPalette";
import { MessagingRail } from "./dashboard/MessagingRail";
import { ChatWindow } from "./dashboard/ChatWindow";
import { ProfileView, SettingsModal } from "./dashboard/ProfileView";
import { FriendsView } from "./dashboard/FriendsView";
import { FilesView, PhotosView, WatchVideosView } from "./dashboard/MediaAndFilesViews";
import { MarketplaceView } from "./dashboard/MarketplaceView";

const CLUB_SWATCHES = ["#4338CA", "#EA580C", "#059669", "#E11D48", "#0284C7", "#D97706"];

export function CommunityWorkspace() {
    const { toast } = useToast();

    const [user, setUser] = useState<User | null>(null);
    const [authChecked, setAuthChecked] = useState(false);
    const [view, setView] = useState<DashboardView>("feed");
    const [profileUserId, setProfileUserId] = useState<number | null>(null);
    const scrollPositions = useRef<Partial<Record<DashboardView, number>>>({});
    const navRequestId = useRef(0);

    // Core data
    const [posts, setPosts] = useState<Post[]>([]);
    const [postsHasMore, setPostsHasMore] = useState(false);
    const [postsLoading, setPostsLoading] = useState(false);
    const [highlightedPostId, setHighlightedPostId] = useState<number | null>(null);

    const [storyGroups, setStoryGroups] = useState<StoryGroup[]>([]);
    const [friends, setFriends] = useState<PersonSummary[]>([]);
    const [incomingRequests, setIncomingRequests] = useState<PersonSummary[]>([]);
    const [outgoingRequests, setOutgoingRequests] = useState<PersonSummary[]>([]);
    const [suggestions, setSuggestions] = useState<PersonSummary[]>([]);
    const [blockedUsers, setBlockedUsers] = useState<BlockedUser[]>([]);

    const [conversations, setConversations] = useState<Conversation[]>([]);
    const [totalUnreadMessages, setTotalUnreadMessages] = useState(0);
    const [activeConversation, setActiveConversation] = useState<Conversation | null>(null);

    const [events, setEvents] = useState<CampusEvent[]>([]);
    const [eventsFilter, setEventsFilter] = useState<"upcoming" | "past" | "mine">("upcoming");
    const [eventsSearch, setEventsSearch] = useState("");

    const [clubs, setClubs] = useState<Club[]>([]);
    const [clubsFilter, setClubsFilter] = useState<"all" | "mine">("all");
    const [clubsSearch, setClubsSearch] = useState("");

    const [lostFound, setLostFound] = useState<LostFoundItem[]>([]);
    const [lfType, setLfType] = useState<"all" | "lost" | "found">("all");
    const [lfStatus, setLfStatus] = useState<"all" | "open" | "resolved">("all");
    const [lfMineOnly, setLfMineOnly] = useState(false);
    const [lfSearch, setLfSearch] = useState("");

    const [photos, setPhotos] = useState<MediaItem[]>([]);
    const [videos, setVideos] = useState<MediaItem[]>([]);
    const [campusFiles, setCampusFiles] = useState<CampusFile[]>([]);
    const [marketplace, setMarketplace] = useState<MarketplaceListing[]>([]);

    const [savedPosts, setSavedPosts] = useState<Post[]>([]);
    const [notifications, setNotifications] = useState<NotificationItem[]>([]);
    const [unreadNotifications, setUnreadNotifications] = useState(0);

    const [viewedProfile, setViewedProfile] = useState<PublicProfile | null>(null);
    const [viewedPosts, setViewedPosts] = useState<Post[]>([]);

    const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});

    // Drawers & Modals
    const [mobileNavOpen, setMobileNavOpen] = useState(false);
    const [discoverOpen, setDiscoverOpen] = useState(false);
    const [messagesDrawerOpen, setMessagesDrawerOpen] = useState(false);
    const [composerModalOpen, setComposerModalOpen] = useState(false);
    const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);
    const [feedFilter, setFeedFilter] = useState<FeedFilter>("recent");
    const [selectedClubId, setSelectedClubId] = useState<number | null>(null);
    const [sidebarCompact, setSidebarCompact] = useState<boolean>(() => {
        try {
            return localStorage.getItem("jis_campus_sidebar_compact") === "1";
        } catch {
            return false;
        }
    });
    const [likersModal, setLikersModal] = useState<{ open: boolean; likes: Liker[] }>({ open: false, likes: [] });
    const [eventModalOpen, setEventModalOpen] = useState(false);
    const [clubModalOpen, setClubModalOpen] = useState(false);
    const [lfModalOpen, setLfModalOpen] = useState(false);
    const [editProfileOpen, setEditProfileOpen] = useState(false);
    const [editFocusField, setEditFocusField] = useState<string | undefined>(undefined);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [confirmState, setConfirmState] = useState<{
        open: boolean;
        title: string;
        message: string;
        confirmLabel: string;
        danger: boolean;
        onConfirm: () => void;
    }>({ open: false, title: "", message: "", confirmLabel: "Confirm", danger: false, onConfirm: () => {} });

    const askConfirm = (opts: Omit<typeof confirmState, "open">) =>
        setConfirmState({ open: true, ...opts });

    const applyUserPreferences = (u: User) => {
        if (u.preferences?.reducedMotion) {
            document.documentElement.dataset.reducedMotion = "true";
        } else {
            delete document.documentElement.dataset.reducedMotion;
        }
    };

    /* =================================================
       LOADERS
    ================================================= */

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
                e.preventDefault();
                setCmdPaletteOpen(o => !o);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, []);

    const toggleSidebarCompact = () => {
        setSidebarCompact(prev => {
            const next = !prev;
            try {
                localStorage.setItem("jis_campus_sidebar_compact", next ? "1" : "0");
            } catch {}
            return next;
        });
    };

    const postsRequest = useRef(0);
    const loadPosts = useCallback(async (reset = true, filterOverride?: FeedFilter, background = false) => {
        const request = ++postsRequest.current;
        if (!background) setPostsLoading(true);
        const activeFilter = filterOverride ?? feedFilter;
        const offset = reset ? 0 : posts.length;
        const res = await api<{ posts: Post[]; hasMore: boolean }>(
            `/api/posts?limit=20&offset=${offset}&filter=${encodeURIComponent(activeFilter)}`
        );
        if (request !== postsRequest.current) return;
        setPostsLoading(false);
        if (res.ok && res.data.success) {
            setPosts(prev => (reset ? res.data.posts : [...prev, ...res.data.posts]));
            setPostsHasMore(Boolean(res.data.hasMore));
        }
    }, [posts.length, feedFilter]);

    const loadStories = useCallback(async () => {
        const res = await api<{ groups: StoryGroup[] }>("/api/stories");
        if (res.ok && res.data.success) setStoryGroups(res.data.groups);
    }, []);

    const loadFriends = useCallback(async () => {
        const res = await api<{
            friends: PersonSummary[];
            incoming: PersonSummary[];
            outgoing: PersonSummary[];
            suggestions: PersonSummary[];
            blocked: BlockedUser[];
        }>("/api/friends");
        if (res.ok && res.data.success) {
            setFriends(res.data.friends || []);
            setIncomingRequests(res.data.incoming || []);
            setOutgoingRequests(res.data.outgoing || []);
            setSuggestions(res.data.suggestions || []);
            setBlockedUsers(res.data.blocked || []);
        }
    }, []);

    const loadConversations = useCallback(async () => {
        const res = await api<{ conversations: Conversation[]; totalUnread: number }>("/api/conversations");
        if (res.ok && res.data.success) {
            setConversations(res.data.conversations || []);
            setTotalUnreadMessages(Number(res.data.totalUnread || 0));
            setActiveConversation(current => current ? res.data.conversations.find(c => c.id === current.id) || current : current);
        }
    }, []);

    const loadEvents = useCallback(async () => {
        const res = await api<{ events: CampusEvent[] }>("/api/events");
        if (res.ok && res.data.success) setEvents(res.data.events);
    }, []);

    const loadClubs = useCallback(async () => {
        const res = await api<{ clubs: Club[] }>("/api/clubs");
        if (res.ok && res.data.success) setClubs(res.data.clubs);
    }, []);

    const loadLostFound = useCallback(async () => {
        const res = await api<{ items: LostFoundItem[] }>("/api/lost-found");
        if (res.ok && res.data.success) setLostFound(res.data.items);
    }, []);

    const loadMedia = useCallback(async (type: "photos" | "videos") => {
        const res = await api<{ items: MediaItem[] }>(`/api/media?type=${type}`);
        if (res.ok && res.data.success) {
            if (type === "photos") setPhotos(res.data.items);
            else setVideos(res.data.items);
        }
    }, []);

    const loadFiles = useCallback(async () => {
        const res = await api<{ files: CampusFile[] }>("/api/files");
        if (res.ok && res.data.success) setCampusFiles(res.data.files);
    }, []);

    const loadMarketplace = useCallback(async () => {
        const res = await api<{ listings: MarketplaceListing[] }>("/api/marketplace");
        if (res.ok && res.data.success) setMarketplace(res.data.listings);
    }, []);

    const loadSaved = useCallback(async () => {
        const res = await api<{ posts: Post[] }>("/api/saved-posts");
        if (res.ok && res.data.success) setSavedPosts(res.data.posts);
    }, []);

    const loadNotifications = useCallback(async () => {
        const res = await api<{ notifications: NotificationItem[]; unreadCount: number }>("/api/notifications");
        if (res.ok && res.data.success) {
            setNotifications(res.data.notifications);
            setUnreadNotifications(Number(res.data.unreadCount || 0));
        }
    }, []);

    const loadProfile = useCallback(async (uid: number) => {
        const reqId = ++navRequestId.current;
        setProfileUserId(uid);
        setViewedProfile(null);
        setViewedPosts([]);
        const [profRes, postsRes] = await Promise.all([
            api<{ user: PublicProfile }>(`/api/users/${uid}/profile`),
            api<{ posts: Post[] }>(`/api/users/${uid}/posts?limit=30&offset=0`)
        ]);
        if (navRequestId.current !== reqId) return;
        if (profRes.ok && profRes.data.success) {
            setViewedProfile(profRes.data.user);
        } else {
            toast("That student profile is unavailable.", "error");
        }
        if (postsRes.ok && postsRes.data.success) setViewedPosts(postsRes.data.posts);
    }, [toast]);

    const focusPostById = useCallback(async (postId: number) => {
        setView("feed");
        window.history.pushState({ view: "feed", postId }, "", `#post-${postId}`);
        let found = posts.some(p => p.id === postId);
        if (!found) {
            const res = await api<{ post: Post }>(`/api/posts/${postId}`);
            if (res.ok && res.data.success && res.data.post) {
                setPosts(prev => (prev.some(p => p.id === res.data.post.id) ? prev : [res.data.post, ...prev]));
                found = true;
            } else {
                toast("That post is no longer available.", "error");
                return;
            }
        }
        if (found) {
            setHighlightedPostId(postId);
            window.setTimeout(() => {
                const el = document.getElementById(`post-${postId}`);
                el?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
            }, 80);
            window.setTimeout(() => setHighlightedPostId(null), 2600);
        }
    }, [posts, toast]);

    const navigate = useCallback(
        async (
            nextView: DashboardView,
            { profileId = null as number | null, postId = null as number | null, pushHash = true, restoreScroll = true } = {}
        ) => {
            if (postId) {
                await focusPostById(postId);
                return;
            }
            scrollPositions.current[view] = window.scrollY;
            setMobileNavOpen(false);
            setDiscoverOpen(false);
            setMessagesDrawerOpen(false);
            setView(nextView);

            const targetProfileId = nextView === "profile" ? (profileId ?? user?.id ?? null) : null;
            if (targetProfileId) setProfileUserId(targetProfileId);

            if (pushHash) {
                const hash =
                    nextView === "profile" && targetProfileId && user && targetProfileId !== user.id
                        ? `#profile-${targetProfileId}`
                        : `#${nextView}`;
                if (window.location.hash !== hash) {
                    window.history.pushState({ view: nextView, profileId: targetProfileId }, "", hash);
                }
            }

            if (nextView === "feed" && posts.length === 0) await loadPosts(true);
            else if (nextView === "explore") await Promise.all([loadEvents(), loadClubs(), loadFriends()]);
            else if (nextView === "friends") await loadFriends();
            else if (nextView === "events") await loadEvents();
            else if (nextView === "videos") await loadMedia("videos");
            else if (nextView === "photos") await loadMedia("photos");
            else if (nextView === "files") await loadFiles();
            else if (nextView === "marketplace") await loadMarketplace();
            else if (nextView === "clubs") await loadClubs();
            else if (nextView === "lost-found") await loadLostFound();
            else if (nextView === "saved") await loadSaved();
            else if (nextView === "notifications") await loadNotifications();
            else if (nextView === "messages") await loadConversations();
            else if (nextView === "profile" && targetProfileId) {
                await Promise.all([loadProfile(targetProfileId), targetProfileId === user?.id ? loadSaved() : Promise.resolve()]);
            }

            if (restoreScroll && typeof scrollPositions.current[nextView] === "number") {
                window.scrollTo({ top: scrollPositions.current[nextView]!, behavior: "auto" });
            } else {
                window.scrollTo({ top: 0, behavior: "auto" });
            }
        },
        [
            view,
            user,
            posts.length,
            focusPostById,
            loadPosts,
            loadFriends,
            loadEvents,
            loadMedia,
            loadFiles,
            loadMarketplace,
            loadClubs,
            loadLostFound,
            loadSaved,
            loadNotifications,
            loadConversations,
            loadProfile
        ]
    );

    // Initial auth check + core hydration
    useEffect(() => {
        let active = true;
        (async () => {
            const me = await api<{ user: User }>("/api/me");
            if (!active) return;
            setAuthChecked(true);
            if (!me.ok || !me.data.success || !me.data.user) {
                const next = encodeURIComponent(window.location.pathname + window.location.hash);
                window.location.href = `/auth/login.html?next=${next}`;
                return;
            }
            const u = me.data.user;
            setUser(u);
            applyUserPreferences(u);

            await Promise.all([
                loadPosts(true),
                loadStories(),
                loadFriends(),
                loadConversations(),
                loadEvents(),
                loadClubs(),
                loadNotifications()
            ]);

            const hash = window.location.hash || "";
            if (/^#post-(\d+)$/.test(hash)) {
                await focusPostById(Number(hash.match(/^#post-(\d+)$/)![1]));
            } else if (/^#profile-(\d+)$/.test(hash)) {
                await navigate("profile", {
                    profileId: Number(hash.match(/^#profile-(\d+)$/)![1]),
                    pushHash: false,
                    restoreScroll: false
                });
            } else if (hash === "#friends") await navigate("friends", { pushHash: false });
            else if (hash === "#events") await navigate("events", { pushHash: false });
            else if (hash === "#videos") await navigate("videos", { pushHash: false });
            else if (hash === "#photos") await navigate("photos", { pushHash: false });
            else if (hash === "#files") await navigate("files", { pushHash: false });
            else if (hash === "#marketplace") await navigate("marketplace", { pushHash: false });
            else if (hash === "#clubs") await navigate("clubs", { pushHash: false });
            else if (hash === "#lost-found") await navigate("lost-found", { pushHash: false });
            else if (hash === "#saved") await navigate("saved", { pushHash: false });
            else if (hash === "#notifications") await navigate("notifications", { pushHash: false });
            else if (hash === "#messages") await navigate("messages", { pushHash: false });
            else if (hash === "#profile") await navigate("profile", { profileId: u.id, pushHash: false });
        })();

        const onStorage = (e: StorageEvent) => {
            if (e.key === "jis_campus_auth_sync") window.location.reload();
        };
        window.addEventListener("storage", onStorage);
        return () => {
            active = false;
            window.removeEventListener("storage", onStorage);
        };
    }, []);

    const liveConnected = useLiveUpdates(Boolean(user), topics => {
        if (topics.has("chat")) void loadConversations();
        if (topics.has("notifications")) void loadNotifications();
        if (topics.has("friends")) void loadFriends();
        if (topics.has("stories")) void loadStories();
        if (topics.has("events")) void loadEvents();
        if (topics.has("clubs")) void loadClubs();
        if (topics.has("feed")) {
            if (view === "feed") void loadPosts(true, undefined, true);
            if (view === "photos" || view === "videos") void loadMedia(view);
            if (view === "saved") void loadSaved();
        }
        if (topics.has("saved") && view === "saved") void loadSaved();
        if (topics.has("marketplace") && view === "marketplace") void loadMarketplace();
        if (topics.has("files") && view === "files") void loadFiles();
        if (topics.has("lost-found") && view === "lost-found") void loadLostFound();
    });

    // A low-rate fallback for networks that interrupt event streaming.
    useEffect(() => {
        if (!user || liveConnected) return;
        const timer = window.setInterval(() => {
            if (document.visibilityState === "visible") {
                loadConversations();
                loadNotifications();
                loadFriends();
            }
        }, 5000);
        return () => window.clearInterval(timer);
    }, [user?.id, liveConnected, loadConversations, loadNotifications, loadFriends]);

    /* =================================================
       MUTATION HANDLERS
    ================================================= */

    const patchPostEverywhere = (postId: number, patch: Partial<Post>) => {
        const apply = (list: Post[]) => list.map(p => (p.id === postId ? { ...p, ...patch } : p));
        setPosts(apply);
        setSavedPosts(prev => (patch.saved_by_me === false ? prev.filter(p => p.id !== postId) : apply(prev)));
        setViewedPosts(apply);
    };

    const removePostEverywhere = (postId: number) => {
        setPosts(prev => prev.filter(p => p.id !== postId));
        setSavedPosts(prev => prev.filter(p => p.id !== postId));
        setViewedPosts(prev => prev.filter(p => p.id !== postId));
    };

    const handleRsvp = async (ev: CampusEvent) => {
        const key = `rsvp-${ev.id}`;
        if (busyIds[key]) return;
        setBusyIds(b => ({ ...b, [key]: true }));
        const res = await api<{ going: boolean; rsvp_count: number }>(`/api/events/${ev.id}/rsvp`, { method: "POST" });
        setBusyIds(b => ({ ...b, [key]: false }));
        if (res.ok && res.data.success) {
            setEvents(prev => prev.map(x => (x.id === ev.id ? { ...x, going: res.data.going, rsvp_count: res.data.rsvp_count } : x)));
            toast(res.data.going ? "Marked as Going." : "RSVP cancelled.", "success");
        }
    };

    const handleSendFriendRequest = async (targetId: number) => {
        const key = `fr-${targetId}`;
        if (busyIds[key]) return;
        setBusyIds(b => ({ ...b, [key]: true }));
        const candidate = suggestions.find(person => person.id === targetId);
        if (candidate) {
            setSuggestions(prev => prev.filter(person => person.id !== targetId));
            setOutgoingRequests(prev => [...prev.filter(person => person.id !== targetId), { ...candidate, requested_at: new Date().toISOString() }]);
        }
        setViewedProfile(prev => prev?.id === targetId ? { ...prev, relationship: "outgoing_pending" } : prev);
        const res = await api<{ status: string }>("/api/friends/request", { method: "POST", body: { userId: targetId } });
        setBusyIds(b => ({ ...b, [key]: false }));
        if (res.ok && res.data.success) {
            toast(res.data.message || "Friend request updated.", "success");
            void loadFriends();
            if (view === "profile" && profileUserId === targetId) void loadProfile(targetId);
        } else {
            if (candidate) {
                setOutgoingRequests(prev => prev.filter(person => person.id !== targetId));
                setSuggestions(prev => prev.some(person => person.id === targetId) ? prev : [candidate, ...prev]);
            }
            setViewedProfile(prev => prev?.id === targetId ? { ...prev, relationship: "none" } : prev);
            toast(res.data.message || "Could not send request.", "error");
            void loadFriends();
            if (view === "profile" && profileUserId === targetId) void loadProfile(targetId);
        }
    };

    const handleRespondFriendRequest = async (requesterId: number, action: "accept" | "decline") => {
        const key = `fr-${requesterId}`;
        if (busyIds[key]) return;
        setBusyIds(b => ({ ...b, [key]: true }));
        const candidate = incomingRequests.find(person => person.id === requesterId);
        if (candidate) {
            setIncomingRequests(prev => prev.filter(person => person.id !== requesterId));
            if (action === "accept") setFriends(prev => [...prev.filter(person => person.id !== requesterId), { ...candidate, connected_at: new Date().toISOString() }]);
        }
        setViewedProfile(prev => prev?.id === requesterId ? { ...prev, relationship: action === "accept" ? "friends" : "none" } : prev);
        const res = await api("/api/friends/respond", { method: "POST", body: { userId: requesterId, action } });
        setBusyIds(b => ({ ...b, [key]: false }));
        if (res.ok && res.data.success) {
            toast(action === "accept" ? "Friend request accepted." : "Request declined.", "success");
            void loadFriends();
            if (view === "profile" && profileUserId === requesterId) void loadProfile(requesterId);
        } else {
            if (candidate) {
                setFriends(prev => prev.filter(person => person.id !== requesterId));
                setIncomingRequests(prev => prev.some(person => person.id === requesterId) ? prev : [candidate, ...prev]);
            }
            setViewedProfile(prev => prev?.id === requesterId ? { ...prev, relationship: "incoming_pending" } : prev);
            toast(res.data.message || "Could not respond to request.", "error");
            void loadFriends();
            if (view === "profile" && profileUserId === requesterId) void loadProfile(requesterId);
        }
    };

    const handleRemoveFriend = async (otherId: number) => {
        const res = await api(`/api/friends/${otherId}`, { method: "DELETE" });
        if (res.ok) {
            toast("Connection updated.", "info");
            await loadFriends();
            if (view === "profile" && profileUserId === otherId) await loadProfile(otherId);
        }
    };

    const handleBlockUser = async (targetId: number) => {
        askConfirm({
            title: "Block this student?",
            message: "They will no longer see your profile, stories, or posts, and you will not be able to message each other.",
            confirmLabel: "Block Student",
            danger: true,
            onConfirm: async () => {
                const res = await api("/api/blocks", { method: "POST", body: { userId: targetId } });
                if (res.ok) {
                    toast("Student blocked.", "info");
                    setActiveConversation(prev => (prev?.peer?.id === targetId ? null : prev));
                    await Promise.all([loadFriends(), loadPosts(true), loadStories(), loadConversations()]);
                    if (view === "profile" && profileUserId === targetId) await navigate("feed");
                }
            }
        });
    };

    const handleUnblockUser = async (targetId: number) => {
        const res = await api(`/api/blocks/${targetId}`, { method: "DELETE" });
        if (res.ok) {
            toast("Student unblocked.", "success");
            await loadFriends();
        }
    };

    const handleStartDirectMessage = async (targetUserId: number) => {
        const res = await api<{ conversation: Conversation }>("/api/conversations/direct", {
            method: "POST",
            body: { userId: targetUserId }
        });
        if (!res.ok || !res.data.success || !res.data.conversation) {
            toast(res.data.message || "Could not open chat.", "error");
            return;
        }
        setActiveConversation(res.data.conversation);
        setMessagesDrawerOpen(false);
        await loadConversations();
    };

    const handleMarkNotificationAndOpen = async (n: NotificationItem) => {
        if (!n.is_read) {
            const res = await api<{ unreadCount: number }>(`/api/notifications/${n.id}/read`, { method: "PATCH" });
            if (res.ok) {
                setNotifications(prev => prev.map(x => (x.id === n.id ? { ...x, is_read: true } : x)));
                setUnreadNotifications(res.data.unreadCount);
            }
        }
        if (n.post_id) await focusPostById(n.post_id);
        else if (n.type === "friend_request" || n.type === "friend_accept") await navigate("friends");
        else if (n.type === "club" || n.type.startsWith("club_")) await navigate("clubs");
        else if (n.actor_id) await navigate("profile", { profileId: n.actor_id, restoreScroll: false });
    };

    const handleLogout = () => {
        askConfirm({
            title: "Sign out of Unisphere?",
            message: "You will be signed out on this browser.",
            confirmLabel: "Sign Out",
            danger: true,
            onConfirm: async () => {
                await api("/api/logout", { method: "POST" });
                sessionStorage.clear();
                try {
                    localStorage.setItem("jis_campus_auth_sync", String(Date.now()));
                } catch {}
                window.location.href = "/index.html";
            }
        });
    };

    if (!authChecked) {
        return (
            <div className="min-h-dvh bg-canvas flex items-center justify-center p-6">
                <div className="w-full max-w-md h-28 rounded-2xl bg-surface border border-rule animate-pulse" />
            </div>
        );
    }

    if (!user) return null;

    const now = new Date();
    const upcomingEvents = events.filter(ev => {
        const dt = parseEventLocalDate(ev.event_date, ev.event_time);
        return !dt || dt >= now;
    });

    const filteredEvents = events.filter(ev => {
        const dt = parseEventLocalDate(ev.event_date, ev.event_time);
        const isPast = dt ? dt < now : false;
        if (eventsFilter === "upcoming" && isPast) return false;
        if (eventsFilter === "past" && !isPast) return false;
        if (eventsFilter === "mine" && !ev.going && ev.created_by !== user.id) return false;
        const q = eventsSearch.trim().toLowerCase();
        return !q || `${ev.title} ${ev.description} ${ev.location || ""}`.toLowerCase().includes(q);
    });

    const filteredClubs = clubs.filter(c => {
        if (clubsFilter === "mine" && !c.joined) return false;
        const q = clubsSearch.trim().toLowerCase();
        return !q || `${c.name} ${c.description || ""}`.toLowerCase().includes(q);
    });

    const filteredLf = lostFound.filter(item => {
        if (lfType !== "all" && item.item_type !== lfType) return false;
        if (lfStatus !== "all" && item.status !== lfStatus) return false;
        if (lfMineOnly && item.created_by !== user.id) return false;
        const q = lfSearch.trim().toLowerCase();
        return !q || `${item.title} ${item.description} ${item.location || ""}`.toLowerCase().includes(q);
    });

    const renderPostItem = (post: Post) => (
        <PostCard
            key={post.id}
            post={post}
            user={user}
            highlighted={highlightedPostId === post.id}
            onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
            onPatchPost={patchPostEverywhere}
            onDeletePost={removePostEverywhere}
            onOpenLikers={likes => setLikersModal({ open: true, likes })}
            onAskConfirm={askConfirm}
        />
    );

    const openEditProfile = (focus?: string) => {
        if (focus === "profilePicture" || focus === "coverPhoto") {
            navigate("profile", { profileId: user.id, restoreScroll: false });
            toast(focus === "profilePicture" ? "Tap the camera button on your avatar to upload." : "Tap Add Cover on your banner to upload.", "info");
            return;
        }
        setEditFocusField(focus);
        setEditProfileOpen(true);
    };

    return (
        <div className="min-h-dvh bg-canvas text-ink">
            {/* STICKY WHITE HEADER (EXACT REFERENCE ORDER) */}
            <DashboardHeader
                user={user}
                unreadNotifications={unreadNotifications}
                unreadMessages={totalUnreadMessages}
                pendingRequests={incomingRequests.length}
                recentRequests={incomingRequests}
                recentNotifications={notifications}
                onNavigate={navigate}
                onOpenMobileNav={() => setMobileNavOpen(true)}
                onOpenMessagesDrawer={() => setMessagesDrawerOpen(true)}
                onOpenCommandPalette={() => setCmdPaletteOpen(true)}
                onOpenSettings={() => setSettingsOpen(true)}
                onRespondRequest={handleRespondFriendRequest}
                onMarkNotificationRead={handleMarkNotificationAndOpen}
                onLogout={handleLogout}
            />

            {/* RESPONSIVE 3-COLUMN + COLLAPSIBLE SIDEBAR APPLICATION SHELL */}
            <div className={`jis-app-shell min-h-[calc(100dvh-64px)] ${sidebarCompact ? "jis-app-shell--compact" : ""}`}>
                {/* COL 1 — COLLAPSIBLE LEFT APPLICATION SIDEBAR */}
                <aside
                    aria-label="Campus navigation"
                    className="hidden lg:block sticky top-[64px] h-[calc(100dvh-64px)] overflow-y-auto no-scrollbar"
                >
                    <LeftSidebar
                        user={user}
                        view={view}
                        profileUserId={profileUserId}
                        pendingRequests={incomingRequests.length}
                        unreadNotifications={unreadNotifications}
                        unreadMessages={totalUnreadMessages}
                        onNavigate={navigate}
                        onOpenSettings={() => setSettingsOpen(true)}
                        onLogout={handleLogout}
                        compact={sidebarCompact}
                        onToggleCompact={toggleSidebarCompact}
                    />
                </aside>

                {/* COL 2 — MAIN CENTER FEED CANVAS */}
                <main
                    id="campusMain"
                    tabIndex={-1}
                    className={`min-w-0 px-3.5 sm:px-5 lg:px-2 py-4 sm:py-5 pb-24 md:pb-12 flex flex-col gap-4 w-full mx-auto ${
                        view === "messages" || view === "clubs" ? "max-w-[820px]" : "max-w-[680px]"
                    }`}
                >
                    {/* FEED VIEW */}
                    {view === "feed" && (
                        <>
                            {/* Compact Feed Header & Filters */}
                            <div className="flex flex-wrap items-center justify-between gap-3 px-0.5">
                                <div className="flex items-center gap-2.5">
                                    <h1 className="font-display text-2xl font-bold tracking-[-0.03em] text-[var(--ink-primary)] m-0">
                                        Campus Feed
                                    </h1>
                                    <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--college-lime)] text-[var(--college-lime-ink)] font-mono text-[10px] font-semibold uppercase tracking-[0.06em]">
                                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--college-lime-ink)] animate-pulse" />
                                        {liveConnected ? "Live" : "Syncing"}
                                    </span>
                                </div>
                                <div className="flex items-center gap-1 p-1 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)] overflow-x-auto no-scrollbar" role="tablist" aria-label="Feed filters">
                                    {(
                                        [
                                            { id: "recent", label: "Recent" },
                                            { id: "following", label: "Following" },
                                            { id: "announcements", label: "Announcements" },
                                            { id: "study", label: "Case Studies" }
                                        ] as const
                                    ).map(tab => {
                                        const active = feedFilter === tab.id;
                                        return (
                                            <button
                                                key={tab.id}
                                                type="button"
                                                role="tab"
                                                aria-selected={active}
                                                onClick={() => {
                                                    setFeedFilter(tab.id);
                                                    loadPosts(true, tab.id);
                                                }}
                                                className={`relative px-3 py-1.5 rounded-full text-xs font-semibold shrink-0 transition-colors cursor-pointer ${
                                                    active
                                                        ? "text-white"
                                                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                                                }`}
                                            >
                                                {active && (
                                                    <motion.span
                                                        layoutId="feed-filter-pill"
                                                        transition={{ type: "spring", stiffness: 460, damping: 34 }}
                                                        className="absolute inset-0 rounded-full bg-[var(--accent-primary)] shadow-xs"
                                                    />
                                                )}
                                                <span className="relative z-10">{tab.label}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            <StoriesStrip
                                user={user}
                                groups={storyGroups}
                                onRefresh={loadStories}
                                onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
                            />

                            <PostComposer
                                user={user}
                                onPublished={newPost => {
                                    setPosts(prev => [newPost, ...prev]);
                                    if (newPost.attachment_url) loadFiles();
                                }}
                                onOpenEventModal={() => setEventModalOpen(true)}
                                externalModalOpen={composerModalOpen}
                                onExternalModalChange={setComposerModalOpen}
                            />

                            {/* Compact Mobile Requests / Profile Shortcut Strip */}
                            {incomingRequests.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => navigate("friends")}
                                    className="md:hidden flex items-center justify-between gap-2 px-4 py-2.5 rounded-2xl bg-surface border border-rule shadow-card text-xs font-semibold text-ink cursor-pointer"
                                >
                                    <span>
                                        You have <strong className="text-cobalt">{incomingRequests.length}</strong> pending friend {incomingRequests.length === 1 ? "request" : "requests"}
                                    </span>
                                    <span className="text-terracotta-text">Review →</span>
                                </button>
                            )}

                            <div className="flex flex-col gap-4">
                                {postsLoading && posts.length === 0 ? (
                                    <div className="h-44 rounded-2xl bg-surface border border-rule animate-pulse" />
                                ) : posts.length > 0 ? (
                                    posts.map(renderPostItem)
                                ) : (
                                    <div className="bg-surface border border-dashed border-rule-strong rounded-2xl p-10 text-center">
                                        <h2 className="text-base font-bold text-ink m-0">Your campus feed is quiet</h2>
                                        <p className="text-xs text-ink-2 mt-1 mb-0">
                                            Share a campus update, study note, or photo above to start the conversation.
                                        </p>
                                    </div>
                                )}
                            </div>

                            {postsHasMore && (
                                <div className="text-center pt-1">
                                    <button
                                        type="button"
                                        onClick={() => loadPosts(false)}
                                        className="btn-press min-h-[40px] px-5 rounded-xl border border-rule-strong bg-surface text-xs font-semibold text-ink hover:bg-field cursor-pointer"
                                    >
                                        Load more posts
                                    </button>
                                </div>
                            )}
                        </>
                    )}

                    {/* EXPLORE VIEW */}
                    {view === "explore" && (
                        <ExploreView
                            events={upcomingEvents}
                            clubs={clubs}
                            suggestions={suggestions}
                            onNavigate={navigate}
                            onOpenClubDetail={cid => {
                                setSelectedClubId(cid);
                                navigate("clubs");
                            }}
                            onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
                            onAddFriend={handleSendFriendRequest}
                            onToggleRsvp={handleRsvp}
                        />
                    )}

                    {/* FRIENDS VIEW */}
                    {view === "friends" && (
                        <FriendsView
                            friends={friends}
                            incoming={incomingRequests}
                            outgoing={outgoingRequests}
                            blocked={blockedUsers}
                            onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
                            onStartMessage={handleStartDirectMessage}
                            onSendRequest={handleSendFriendRequest}
                            onRespondRequest={handleRespondFriendRequest}
                            onRemoveFriend={handleRemoveFriend}
                            onUnblock={handleUnblockUser}
                        />
                    )}

                    {/* EVENTS VIEW */}
                    {view === "events" && (
                        <>
                            <div className="flex flex-wrap items-end justify-between gap-3">
                                <div>
                                    <h1 className="text-2xl font-extrabold tracking-[-0.02em] text-ink m-0">Campus Events</h1>
                                    <p className="text-sm text-ink-2 mt-0.5 mb-0">RSVP to seminars, fests, and gatherings at Agarpara.</p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setEventModalOpen(true)}
                                    className="btn-press inline-flex items-center gap-1.5 min-h-[38px] px-4 rounded-xl bg-cobalt text-xs font-semibold text-surface hover:bg-cobalt-hover cursor-pointer"
                                >
                                    <Plus size={15} weight="bold" /> Create Event
                                </button>
                            </div>

                            <div className="flex flex-col gap-2.5">
                                <input
                                    type="search"
                                    value={eventsSearch}
                                    onChange={e => setEventsSearch(e.target.value)}
                                    placeholder="Search events by title or venue..."
                                    aria-label="Search events"
                                    className="w-full min-h-[40px] px-3.5 rounded-xl border border-rule bg-surface text-sm text-ink"
                                />
                                <div className="flex flex-wrap gap-1.5">
                                    {(["upcoming", "past", "mine"] as const).map(f => (
                                        <button
                                            key={f}
                                            type="button"
                                            onClick={() => setEventsFilter(f)}
                                            className={`btn-press min-h-[34px] px-3.5 rounded-xl text-xs font-semibold border cursor-pointer ${
                                                eventsFilter === f ? "bg-cobalt border-cobalt text-surface" : "bg-surface border-rule text-ink-2"
                                            }`}
                                        >
                                            {f === "upcoming" ? "Upcoming" : f === "past" ? "Past" : "My Events"}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className="flex flex-col gap-3">
                                {filteredEvents.length > 0 ? (
                                    filteredEvents.map(ev => {
                                        const parts = formatEventDateParts(ev.event_date);
                                        const canDel = ev.created_by === user.id || user.isAdmin;
                                        return (
                                            <article key={ev.id} className="bg-surface border border-rule shadow-card rounded-2xl p-5 grid grid-cols-[60px_minmax(0,1fr)] gap-4 items-start">
                                                <div className="rounded-xl border border-rule bg-field text-center py-2.5 px-1 font-mono">
                                                    <strong className="block text-xl font-bold text-terracotta leading-none tabular-nums">{parts.day}</strong>
                                                    <span className="block text-[10px] text-ink-muted mt-1">{parts.month}</span>
                                                </div>
                                                <div className="min-w-0">
                                                    <h2 className="text-lg font-bold m-0 text-ink">{ev.title}</h2>
                                                    <p className="text-sm text-ink-2 mt-1 mb-0 leading-relaxed">{ev.description}</p>
                                                    <div className="flex flex-wrap gap-3 mt-2.5 text-xs text-ink-muted">
                                                        <span className="inline-flex items-center gap-1"><CalendarBlank size={14} /> {parts.full}</span>
                                                        {ev.event_time && <span className="inline-flex items-center gap-1"><Clock size={14} /> {formatTime12(ev.event_time)}</span>}
                                                        {ev.location && <span className="inline-flex items-center gap-1"><MapPin size={14} /> {ev.location}</span>}
                                                        <span className="inline-flex items-center gap-1 tabular-nums"><UsersThree size={14} /> {ev.rsvp_count} going</span>
                                                    </div>
                                                    <div className="mt-3.5 pt-3 border-t border-rule flex flex-wrap items-center justify-between gap-2">
                                                        <span className="text-xs text-ink-muted">Hosted by {ev.creator_name || "JIS Student"}</span>
                                                        <div className="flex items-center gap-2">
                                                            <button
                                                                type="button"
                                                                aria-pressed={ev.going}
                                                                disabled={Boolean(busyIds[`rsvp-${ev.id}`])}
                                                                onClick={() => handleRsvp(ev)}
                                                                className={`btn-press inline-flex items-center gap-1.5 min-h-[34px] px-3.5 rounded-xl text-xs font-semibold cursor-pointer ${
                                                                    ev.going ? "border border-cobalt bg-cobalt-soft text-cobalt" : "bg-cobalt text-surface hover:bg-cobalt-hover"
                                                                }`}
                                                            >
                                                                {ev.going ? <><Check size={14} weight="bold" /> Going</> : "Going"}
                                                            </button>
                                                            {canDel && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                        askConfirm({
                                                                            title: "Delete event?",
                                                                            message: "This event and its RSVPs will be permanently removed.",
                                                                            confirmLabel: "Delete Event",
                                                                            danger: true,
                                                                            onConfirm: async () => {
                                                                                const res = await api(`/api/events/${ev.id}`, { method: "DELETE" });
                                                                                if (res.ok) {
                                                                                    setEvents(prev => prev.filter(x => x.id !== ev.id));
                                                                                    toast("Event deleted.", "success");
                                                                                }
                                                                            }
                                                                        })
                                                                    }
                                                                    className="btn-press min-h-[34px] px-3 rounded-xl bg-crimson-soft text-xs font-semibold text-crimson cursor-pointer"
                                                                >
                                                                    Delete
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>
                                            </article>
                                        );
                                    })
                                ) : (
                                    <div className="bg-surface border border-dashed border-rule-strong rounded-2xl p-10 text-center">
                                        <h2 className="text-base font-bold m-0">No matching events</h2>
                                        <p className="text-xs text-ink-2 mt-1 mb-0">Try another filter or schedule a new campus event.</p>
                                    </div>
                                )}
                            </div>
                        </>
                    )}

                    {/* WATCH VIDEOS */}
                    {view === "videos" && (
                        <WatchVideosView
                            items={videos}
                            onOpenPost={focusPostById}
                            onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
                            onUploadVideo={() => {
                                setView("feed");
                                setComposerModalOpen(true);
                            }}
                        />
                    )}

                    {/* PHOTOS */}
                    {view === "photos" && (
                        <PhotosView
                            items={photos}
                            onOpenPost={focusPostById}
                            onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
                            onUploadPhoto={() => {
                                setView("feed");
                                setComposerModalOpen(true);
                            }}
                        />
                    )}

                    {/* FILES */}
                    {view === "files" && (
                        <FilesView
                            user={user}
                            files={campusFiles}
                            onRefresh={loadFiles}
                            onOpenPost={focusPostById}
                        />
                    )}

                    {/* MARKETPLACE */}
                    {view === "marketplace" && (
                        <MarketplaceView
                            user={user}
                            listings={marketplace}
                            onRefresh={loadMarketplace}
                            onMessageSeller={handleStartDirectMessage}
                            onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
                        />
                    )}

                    {/* CLUBS VIEW (WHATSAPP-COMMUNITY STYLE + ADMIN APPROVAL) */}
                    {view === "clubs" && (
                        <ClubsWorkspaceView
                            user={user}
                            clubs={clubs}
                            initialClubId={selectedClubId}
                            onClubsChanged={loadClubs}
                            onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
                        />
                    )}

                    {/* LOST & FOUND VIEW */}
                    {view === "lost-found" && (
                        <>
                            <div className="flex flex-wrap items-end justify-between gap-3">
                                <div>
                                    <h1 className="text-2xl font-extrabold tracking-[-0.02em] text-ink m-0">Lost &amp; Found</h1>
                                    <p className="text-sm text-ink-2 mt-0.5 mb-0">Report misplaced or found belongings on campus.</p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setLfModalOpen(true)}
                                    className="btn-press inline-flex items-center gap-1.5 min-h-[38px] px-4 rounded-xl bg-cobalt text-xs font-semibold text-surface hover:bg-cobalt-hover cursor-pointer"
                                >
                                    <Plus size={15} weight="bold" /> Report Item
                                </button>
                            </div>

                            <div className="flex flex-col gap-2.5">
                                <input
                                    type="search"
                                    value={lfSearch}
                                    onChange={e => setLfSearch(e.target.value)}
                                    placeholder="Search items, locations, or descriptions..."
                                    aria-label="Search lost and found"
                                    className="w-full min-h-[40px] px-3.5 rounded-xl border border-rule bg-surface text-sm text-ink"
                                />
                                <div className="flex flex-wrap gap-1.5">
                                    {(["all", "lost", "found"] as const).map(t => (
                                        <button
                                            key={t}
                                            type="button"
                                            onClick={() => setLfType(t)}
                                            className={`btn-press min-h-[32px] px-3 rounded-xl text-xs font-semibold border cursor-pointer ${
                                                lfType === t ? "bg-cobalt border-cobalt text-surface" : "bg-surface border-rule text-ink-2"
                                            }`}
                                        >
                                            {t === "all" ? "All Types" : t === "lost" ? "Lost" : "Found"}
                                        </button>
                                    ))}
                                    <button
                                        type="button"
                                        onClick={() => setLfStatus(s => (s === "open" ? "all" : "open"))}
                                        className={`btn-press min-h-[32px] px-3 rounded-xl text-xs font-semibold border cursor-pointer ${
                                            lfStatus === "open" ? "bg-cobalt border-cobalt text-surface" : "bg-surface border-rule text-ink-2"
                                        }`}
                                    >
                                        Open Only
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setLfStatus(s => (s === "resolved" ? "all" : "resolved"))}
                                        className={`btn-press min-h-[32px] px-3 rounded-xl text-xs font-semibold border cursor-pointer ${
                                            lfStatus === "resolved" ? "bg-cobalt border-cobalt text-surface" : "bg-surface border-rule text-ink-2"
                                        }`}
                                    >
                                        Resolved
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setLfMineOnly(m => !m)}
                                        className={`btn-press min-h-[32px] px-3 rounded-xl text-xs font-semibold border cursor-pointer ${
                                            lfMineOnly ? "bg-cobalt border-cobalt text-surface" : "bg-surface border-rule text-ink-2"
                                        }`}
                                    >
                                        My Reports
                                    </button>
                                </div>
                            </div>

                            <div className="flex flex-col gap-3">
                                {filteredLf.length > 0 ? (
                                    filteredLf.map(item => {
                                        const canManage = item.created_by === user.id || user.isAdmin;
                                        const isResolved = item.status === "resolved";
                                        return (
                                            <article key={item.id} className="bg-surface border border-rule shadow-card rounded-2xl p-5">
                                                <div className="flex items-center gap-2 flex-wrap mb-2">
                                                    <Badge tone={item.item_type === "lost" ? "crimson" : "forest"}>
                                                        {item.item_type === "lost" ? "Lost" : "Found"}
                                                    </Badge>
                                                    <Badge tone={isResolved ? "forest" : "ochre"}>
                                                        {isResolved ? "Resolved" : "Open"}
                                                    </Badge>
                                                    <span className="ml-auto text-xs text-ink-muted">{formatRelativeTime(item.created_at)}</span>
                                                </div>
                                                <h2 className="text-lg font-bold m-0 text-ink">{item.title}</h2>
                                                <p className="text-sm text-ink-2 mt-1 mb-0">{item.description}</p>
                                                <div className="flex flex-wrap gap-3 mt-2.5 text-xs text-ink-muted">
                                                    {item.location && <span className="inline-flex items-center gap-1"><MapPin size={14} /> {item.location}</span>}
                                                    {item.contact && <span className="inline-flex items-center gap-1"><Tag size={14} /> Contact: {item.contact}</span>}
                                                </div>
                                                <div className="mt-3.5 pt-3 border-t border-rule flex flex-wrap items-center justify-between gap-2">
                                                    <span className="text-xs text-ink-muted">Reported by {item.creator_name || "Student"}</span>
                                                    {canManage && (
                                                        <div className="flex items-center gap-2">
                                                            {!isResolved && (
                                                                <button
                                                                    type="button"
                                                                    onClick={async () => {
                                                                        const res = await api(`/api/lost-found/${item.id}/resolve`, { method: "PATCH" });
                                                                        if (res.ok) {
                                                                            setLostFound(prev => prev.map(x => (x.id === item.id ? { ...x, status: "resolved" } : x)));
                                                                            toast("Item marked as resolved.", "success");
                                                                        }
                                                                    }}
                                                                    className="btn-press inline-flex items-center gap-1 min-h-[34px] px-3 rounded-xl border border-rule-strong bg-surface text-xs font-semibold text-ink cursor-pointer"
                                                                >
                                                                    <Check size={14} /> Mark Resolved
                                                                </button>
                                                            )}
                                                            <button
                                                                type="button"
                                                                onClick={() =>
                                                                    askConfirm({
                                                                        title: "Delete report?",
                                                                        message: "This lost & found report will be permanently removed.",
                                                                        confirmLabel: "Delete",
                                                                        danger: true,
                                                                        onConfirm: async () => {
                                                                            const res = await api(`/api/lost-found/${item.id}`, { method: "DELETE" });
                                                                            if (res.ok) {
                                                                                setLostFound(prev => prev.filter(x => x.id !== item.id));
                                                                                toast("Report deleted.", "success");
                                                                            }
                                                                        }
                                                                    })
                                                                }
                                                                className="btn-press min-h-[34px] px-3 rounded-xl bg-crimson-soft text-xs font-semibold text-crimson cursor-pointer"
                                                            >
                                                                Delete
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>
                                            </article>
                                        );
                                    })
                                ) : (
                                    <div className="bg-surface border border-dashed border-rule-strong rounded-2xl p-10 text-center">
                                        <h2 className="text-base font-bold m-0">No matching reports</h2>
                                        <p className="text-xs text-ink-2 mt-1 mb-0">Adjust your filters or submit a lost or found report.</p>
                                    </div>
                                )}
                            </div>
                        </>
                    )}

                    {/* SAVED POSTS VIEW */}
                    {view === "saved" && (
                        <>
                            <div>
                                <h1 className="text-2xl font-extrabold tracking-[-0.02em] text-ink m-0">Saved Posts</h1>
                                <p className="text-sm text-ink-2 mt-0.5 mb-0">Private bookmarks visible only to your account.</p>
                            </div>
                            <div className="flex flex-col gap-4">
                                {savedPosts.length > 0 ? (
                                    savedPosts.map(renderPostItem)
                                ) : (
                                    <div className="bg-surface border border-dashed border-rule-strong rounded-2xl p-10 text-center">
                                        <h2 className="text-base font-bold m-0">No saved posts yet</h2>
                                        <p className="text-xs text-ink-2 mt-1 mb-0">Bookmark posts from the feed to revisit them here.</p>
                                    </div>
                                )}
                            </div>
                        </>
                    )}

                    {/* NOTIFICATIONS VIEW */}
                    {view === "notifications" && (
                        <>
                            <div className="flex flex-wrap items-end justify-between gap-3">
                                <div>
                                    <h1 className="text-2xl font-extrabold tracking-[-0.02em] text-ink m-0">Notifications</h1>
                                    <p className="text-sm text-ink-2 mt-0.5 mb-0">
                                        {unreadNotifications > 0 ? `${unreadNotifications} unread` : "All caught up."}
                                    </p>
                                </div>
                                {unreadNotifications > 0 && (
                                    <button
                                        type="button"
                                        onClick={async () => {
                                            const res = await api("/api/notifications/read-all", { method: "PATCH" });
                                            if (res.ok) {
                                                setNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
                                                setUnreadNotifications(0);
                                                toast("All notifications marked as read.", "success");
                                            }
                                        }}
                                        className="btn-press min-h-[36px] px-3.5 rounded-xl border border-rule-strong bg-surface text-xs font-semibold text-ink hover:bg-field cursor-pointer"
                                    >
                                        Mark all read
                                    </button>
                                )}
                            </div>

                            <div className="flex flex-col gap-2.5">
                                {notifications.length > 0 ? (
                                    notifications.map(n => (
                                        <article
                                            key={n.id}
                                            className={`bg-surface border rounded-2xl p-4 shadow-card flex items-start gap-3 ${
                                                n.is_read ? "border-rule" : "border-cobalt/40 bg-cobalt-soft/25"
                                            }`}
                                        >
                                            <Avatar name={n.actor_name} src={n.actor_profile_picture} size="sm" />
                                            <div className="flex-1 min-w-0">
                                                <p className="text-sm text-ink m-0">{n.message}</p>
                                                <span className="text-xs text-ink-muted">{formatRelativeTime(n.created_at)}</span>
                                                <div className="flex flex-wrap gap-2 mt-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => handleMarkNotificationAndOpen(n)}
                                                        className="btn-press min-h-[32px] px-3 rounded-xl border border-rule-strong bg-surface text-xs font-semibold text-ink cursor-pointer"
                                                    >
                                                        Open
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={async () => {
                                                            const res = await api<{ unreadCount: number }>(`/api/notifications/${n.id}`, { method: "DELETE" });
                                                            if (res.ok) {
                                                                setNotifications(prev => prev.filter(x => x.id !== n.id));
                                                                setUnreadNotifications(res.data.unreadCount);
                                                            }
                                                        }}
                                                        className="btn-press min-h-[32px] px-3 rounded-xl text-xs font-semibold text-crimson hover:bg-crimson-soft cursor-pointer"
                                                    >
                                                        Delete
                                                    </button>
                                                </div>
                                            </div>
                                        </article>
                                    ))
                                ) : (
                                    <div className="bg-surface border border-dashed border-rule-strong rounded-2xl p-10 text-center">
                                        <h2 className="text-base font-bold m-0">No notifications</h2>
                                        <p className="text-xs text-ink-2 mt-1 mb-0">Friend requests, likes, and comments appear here.</p>
                                    </div>
                                )}
                            </div>
                        </>
                    )}

                    {/* DEDICATED INBOX / MESSAGES VIEW (2-PANE ON DESKTOP, FULL-SCREEN ON MOBILE) */}
                    {view === "messages" && (
                        <div className="jis-card rounded-2xl overflow-hidden h-[calc(100dvh-140px)] min-h-[500px] md:grid md:grid-cols-[290px_minmax(0,1fr)]">
                            <div className={`${activeConversation ? "hidden md:block" : "block"} h-full border-r border-[var(--border-subtle)] p-3 overflow-hidden`}>
                                <MessagingRail
                                    user={user}
                                    conversations={conversations}
                                    activeConversationId={activeConversation?.id ?? null}
                                    friends={friends}
                                    onSelectConversation={conv => setActiveConversation(conv)}
                                    onConversationCreated={conv => {
                                        setActiveConversation(conv);
                                        loadConversations();
                                    }}
                                />
                            </div>
                            <div className={`${activeConversation ? "block" : "hidden md:flex md:items-center md:justify-center"} h-full overflow-hidden`}>
                                {activeConversation ? (
                                    <ChatWindow
                                        key={activeConversation.id}
                                        liveConnected={liveConnected}
                                        user={user}
                                        conversation={activeConversation}
                                        fullScreen
                                        onClose={() => setActiveConversation(null)}
                                        onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
                                        onRefreshConversations={loadConversations}
                                        onLeftGroup={cid => {
                                            setActiveConversation(null);
                                            setConversations(prev => prev.filter(c => c.id !== cid));
                                        }}
                                    />
                                ) : (
                                    <div className="text-center p-6 max-w-xs">
                                        <MessageCircle size={28} className="mx-auto mb-2 text-[var(--ink-muted)]" />
                                        <p className="text-sm font-semibold text-[var(--ink-primary)] m-0">Select a conversation</p>
                                        <p className="text-xs text-[var(--ink-muted)] mt-1 mb-0">
                                            Pick a direct message or study group from the left, or start a new chat.
                                        </p>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* PROFILE VIEW */}
                    {view === "profile" && (
                        <ProfileView
                            user={user}
                            profile={viewedProfile}
                            posts={viewedPosts}
                            savedPosts={savedPosts}
                            onBack={() => navigate("feed")}
                            onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
                            onUserUpdated={updated => {
                                setUser(updated);
                                applyUserPreferences(updated);
                                // Reflect avatar/name changes immediately in feed posts
                                setPosts(prev =>
                                    prev.map(p =>
                                        p.user_id === updated.id
                                            ? { ...p, full_name: updated.fullName, profile_picture: updated.profilePicture, department: updated.department }
                                            : p
                                    )
                                );
                            }}
                            onRefreshProfile={loadProfile}
                            onEditProfile={openEditProfile}
                            onOpenSettings={() => setSettingsOpen(true)}
                            onStartMessage={handleStartDirectMessage}
                            onRespondRequest={handleRespondFriendRequest}
                            onSendRequest={handleSendFriendRequest}
                            onRemoveFriend={handleRemoveFriend}
                            onBlockUser={handleBlockUser}
                            renderPost={renderPostItem}
                        />
                    )}
                </main>

                {/* COL 3 — CAMPUS PULSE CONTEXTUAL RAIL (Replaces InnerRightColumn & removes 4th column) */}
                <div className="hidden xl:block py-5">
                    <CampusPulseRail
                        user={user}
                        events={upcomingEvents}
                        clubs={clubs}
                        friendRequests={incomingRequests}
                        suggestions={suggestions}
                        onOpenSettings={() => setSettingsOpen(true)}
                        onOpenEvents={() => navigate("events")}
                        onOpenFriends={() => navigate("friends")}
                        onOpenClubs={() => navigate("clubs")}
                        onOpenClubDetail={cid => {
                            setSelectedClubId(cid);
                            navigate("clubs");
                        }}
                        onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
                        onAcceptRequest={uid => handleRespondFriendRequest(uid, "accept")}
                        onDeclineRequest={uid => handleRespondFriendRequest(uid, "decline")}
                        onAddFriend={handleSendFriendRequest}
                        onToggleRsvp={handleRsvp}
                    />
                </div>
            </div>

            {/* FLOATING DESKTOP MESSAGES ACCESS PILL */}
            {view !== "messages" && !activeConversation && (
                <button
                    type="button"
                    onClick={() => setMessagesDrawerOpen(true)}
                    aria-label="Open campus messages"
                    className="hidden lg:inline-flex fixed right-6 bottom-6 z-40 btn-press items-center gap-2.5 h-11 px-4 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-[var(--shadow-float)] hover:border-[var(--accent-primary)]/50 hover:-translate-y-0.5 transition-all cursor-pointer"
                >
                    <span className="relative flex items-center justify-center">
                        <MessageCircle size={17} strokeWidth={2} className="text-[var(--accent-primary)]" />
                        {totalUnreadMessages > 0 && (
                            <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--college-lime)] ring-2 ring-[var(--bg-surface)]" />
                        )}
                    </span>
                    <span className="text-xs font-semibold">Messages</span>
                    {totalUnreadMessages > 0 && (
                        <span className="px-1.5 min-w-[20px] h-5 rounded-full bg-[var(--accent-primary)] text-white text-[11px] font-bold inline-flex items-center justify-center tabular-nums">
                            {totalUnreadMessages}
                        </span>
                    )}
                </button>
            )}

            {/* DOCKED CHAT WINDOW (Desktop when a conversation is open and not on #messages) */}
            {activeConversation && view !== "messages" && (
                <div className="hidden md:block fixed right-6 bottom-6 z-50 w-[380px] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-float)] overflow-hidden">
                    <ChatWindow
                        key={activeConversation.id}
                        liveConnected={liveConnected}
                        user={user}
                        conversation={activeConversation}
                        onClose={() => setActiveConversation(null)}
                        onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
                        onRefreshConversations={loadConversations}
                        onLeftGroup={cid => {
                            setActiveConversation(null);
                            setConversations(prev => prev.filter(c => c.id !== cid));
                        }}
                    />
                </div>
            )}

            {/* COMMAND PALETTE (Ctrl/Cmd + K) */}
            <CommandPalette
                open={cmdPaletteOpen}
                onOpenChange={setCmdPaletteOpen}
                onNavigate={tab => navigate(tab)}
                onOpenProfile={uid => navigate("profile", { profileId: uid, restoreScroll: false })}
                onOpenMessages={() => setMessagesDrawerOpen(true)}
            />

            {/* TABLET LEFT NAVIGATION DRAWER (RADIX) */}
            <Dialog.Root open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
                <Dialog.Portal>
                    <Dialog.Overlay className="dialog-overlay fixed inset-0 z-[95] bg-black/50 backdrop-blur-[3px]" />
                    <Dialog.Content className="drawer-left fixed top-0 bottom-0 left-0 z-[96] w-[260px] bg-surface border-r border-rule shadow-2xl">
                        <Dialog.Title className="sr-only">Campus Navigation</Dialog.Title>
                        <LeftSidebar
                            user={user}
                            view={view}
                            profileUserId={profileUserId}
                            pendingRequests={incomingRequests.length}
                            onNavigate={navigate}
                            onOpenSettings={() => { setMobileNavOpen(false); setSettingsOpen(true); }}
                            onLogout={handleLogout}
                        />
                    </Dialog.Content>
                </Dialog.Portal>
            </Dialog.Root>

            {/* LAPTOP / TABLET / PHONE MESSAGES DRAWER (RADIX) */}
            <Dialog.Root open={messagesDrawerOpen} onOpenChange={setMessagesDrawerOpen}>
                <Dialog.Portal>
                    <Dialog.Overlay className="dialog-overlay fixed inset-0 z-[95] bg-black/30 backdrop-blur-[2px]" />
                    <Dialog.Content className="drawer-right fixed top-0 bottom-0 right-0 z-[96] w-[min(340px,100vw)] bg-surface border-l border-rule shadow-2xl flex flex-col">
                        <div className="px-4 py-3 border-b border-rule flex items-center justify-between">
                            <Dialog.Title className="text-base font-bold text-ink m-0">Messages &amp; Groups</Dialog.Title>
                            <Dialog.Close asChild>
                                <button type="button" aria-label="Close messages" className="w-8 h-8 rounded-xl inline-flex items-center justify-center text-ink-2 hover:bg-field cursor-pointer">
                                    <X size={18} />
                                </button>
                            </Dialog.Close>
                        </div>
                        <div className="flex-1 overflow-hidden p-3">
                            <MessagingRail
                                user={user}
                                conversations={conversations}
                                activeConversationId={activeConversation?.id ?? null}
                                friends={friends}
                                onSelectConversation={conv => {
                                    setActiveConversation(conv);
                                    setMessagesDrawerOpen(false);
                                    if (window.innerWidth < 768) {
                                        setView("messages");
                                    }
                                }}
                                onOpenAllMessages={() => {
                                    setMessagesDrawerOpen(false);
                                    navigate("messages");
                                }}
                                onConversationCreated={conv => {
                                    setActiveConversation(conv);
                                    setMessagesDrawerOpen(false);
                                    loadConversations();
                                    if (window.innerWidth < 768) setView("messages");
                                }}
                            />
                        </div>
                    </Dialog.Content>
                </Dialog.Portal>
            </Dialog.Root>

            {/* PHONE 5-TAB BOTTOM NAVIGATION (Feed | Discover | Create | Friends | Profile) */}
            <nav
                aria-label="Mobile navigation"
                className="md:hidden fixed left-0 right-0 bottom-0 z-50 bg-surface/96 backdrop-blur-md border-t border-rule grid grid-cols-5 gap-1 px-1.5 pt-1.5 pb-[calc(6px+env(safe-area-inset-bottom,0px))]"
            >
                <button
                    type="button"
                    aria-current={view === "feed" ? "page" : undefined}
                    onClick={() => navigate("feed")}
                    className={`flex flex-col items-center justify-center gap-0.5 min-h-[48px] rounded-xl text-[10px] font-semibold cursor-pointer ${
                        view === "feed" ? "text-cobalt bg-cobalt-soft/70" : "text-ink-2"
                    }`}
                >
                    <SquaresFour size={20} weight={view === "feed" ? "fill" : "regular"} />
                    <span>Feed</span>
                </button>

                <button
                    type="button"
                    onClick={() => setDiscoverOpen(true)}
                    aria-expanded={discoverOpen}
                    className="flex flex-col items-center justify-center gap-0.5 min-h-[48px] rounded-xl text-[10px] font-semibold text-ink-2 cursor-pointer"
                >
                    <Compass size={20} />
                    <span>Discover</span>
                </button>

                <button
                    type="button"
                    aria-label="Create post"
                    onClick={() => {
                        if (view !== "feed") setView("feed");
                        setComposerModalOpen(true);
                    }}
                    className="flex flex-col items-center justify-center gap-0.5 min-h-[48px] rounded-xl text-[10px] font-semibold text-cobalt cursor-pointer"
                >
                    <PlusCircle size={24} weight="fill" />
                    <span>Create</span>
                </button>

                <button
                    type="button"
                    aria-current={view === "friends" ? "page" : undefined}
                    onClick={() => navigate("friends")}
                    className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[48px] rounded-xl text-[10px] font-semibold cursor-pointer ${
                        view === "friends" ? "text-cobalt bg-cobalt-soft/70" : "text-ink-2"
                    }`}
                >
                    <Users size={20} weight={view === "friends" ? "fill" : "regular"} />
                    <span>Friends</span>
                    {incomingRequests.length > 0 && (
                        <span className="absolute top-1 right-3 min-w-[15px] h-[15px] px-1 rounded-full bg-crimson text-surface text-[9px] font-bold flex items-center justify-center tabular-nums">
                            {incomingRequests.length}
                        </span>
                    )}
                </button>

                <button
                    type="button"
                    aria-current={view === "profile" && profileUserId === user.id ? "page" : undefined}
                    onClick={() => navigate("profile", { profileId: user.id })}
                    className={`flex flex-col items-center justify-center gap-0.5 min-h-[48px] rounded-xl text-[10px] font-semibold cursor-pointer ${
                        view === "profile" && profileUserId === user.id ? "text-cobalt bg-cobalt-soft/70" : "text-ink-2"
                    }`}
                >
                    <UserIcon size={20} weight={view === "profile" && profileUserId === user.id ? "fill" : "regular"} />
                    <span>Profile</span>
                </button>
            </nav>

            {/* MOBILE DISCOVER SHEET (ALL REMAINING FEATURES) */}
            <Dialog.Root open={discoverOpen} onOpenChange={setDiscoverOpen}>
                <Dialog.Portal>
                    <Dialog.Overlay className="dialog-overlay fixed inset-0 z-[90] bg-black/50 backdrop-blur-[3px]" />
                    <Dialog.Content className="sheet-content fixed left-0 right-0 bottom-0 z-[91] bg-surface border-t border-rule rounded-t-3xl p-4 pb-[calc(24px+env(safe-area-inset-bottom,0px))] max-h-[82dvh] overflow-y-auto">
                        <div className="flex items-center justify-between mb-3">
                            <Dialog.Title className="text-lg font-bold m-0">Discover Unisphere</Dialog.Title>
                            <Dialog.Close asChild>
                                <button type="button" aria-label="Close discover menu" className="w-9 h-9 inline-flex items-center justify-center rounded-xl text-ink-2 hover:bg-field cursor-pointer">
                                    <X size={18} />
                                </button>
                            </Dialog.Close>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            {(
                                [
                                    { id: "events", label: "Events", icon: <CalendarBlank size={18} /> },
                                    { id: "videos", label: "Watch Videos", icon: <VideoCamera size={18} /> },
                                    { id: "photos", label: "Photos", icon: <ImageIcon size={18} /> },
                                    { id: "files", label: "Files", icon: <FileText size={18} /> },
                                    { id: "marketplace", label: "Marketplace", icon: <ShoppingBag size={18} /> },
                                    { id: "clubs", label: "Clubs", icon: <UsersThree size={18} /> },
                                    { id: "lost-found", label: "Lost & Found", icon: <Compass size={18} /> },
                                    { id: "saved", label: "Saved", icon: <BookmarkSimple size={18} /> },
                                    { id: "notifications", label: `Alerts${unreadNotifications ? ` (${unreadNotifications})` : ""}`, icon: <Bell size={18} /> }
                                ] as Array<{ id: DashboardView; label: string; icon: React.ReactNode }>
                            ).map(item => (
                                <button
                                    key={item.id}
                                    type="button"
                                    onClick={() => navigate(item.id)}
                                    className="flex items-center gap-2.5 min-h-[46px] px-3.5 rounded-xl border border-rule bg-field text-xs font-semibold text-ink cursor-pointer"
                                >
                                    <span className="text-cobalt">{item.icon}</span>
                                    <span className="truncate">{item.label}</span>
                                </button>
                            ))}
                            <button
                                type="button"
                                onClick={() => { setDiscoverOpen(false); setSettingsOpen(true); }}
                                className="flex items-center gap-2.5 min-h-[46px] px-3.5 rounded-xl border border-rule bg-field text-xs font-semibold text-ink cursor-pointer"
                            >
                                <GearSix size={18} className="text-cobalt" /> Settings
                            </button>
                            {user.isAdmin && (
                                <a href="/admin/admin.html" className="flex items-center gap-2.5 min-h-[46px] px-3.5 rounded-xl border border-rule bg-field text-xs font-semibold text-ink no-underline">
                                    <ShieldCheck size={18} className="text-cobalt" /> Admin
                                </a>
                            )}
                            <button
                                type="button"
                                onClick={() => { setDiscoverOpen(false); handleLogout(); }}
                                className="flex items-center justify-center gap-2 min-h-[46px] px-3.5 rounded-xl border border-crimson/30 bg-crimson-soft text-xs font-semibold text-crimson cursor-pointer col-span-2"
                            >
                                <SignOut size={18} /> Sign Out
                            </button>
                        </div>
                    </Dialog.Content>
                </Dialog.Portal>
            </Dialog.Root>

            {/* LIKERS MODAL */}
            <ModalDialog
                open={likersModal.open}
                onOpenChange={open => setLikersModal(prev => ({ ...prev, open }))}
                title={`Liked by (${likersModal.likes.length})`}
            >
                <div className="flex flex-col gap-2">
                    {likersModal.likes.length > 0 ? (
                        likersModal.likes.map(l => (
                            <button
                                key={l.user_id}
                                type="button"
                                onClick={() => {
                                    setLikersModal({ open: false, likes: [] });
                                    navigate("profile", { profileId: l.user_id, restoreScroll: false });
                                }}
                                className="flex items-center gap-3 w-full text-left p-2 rounded-xl hover:bg-field bg-transparent border-0 cursor-pointer"
                            >
                                <Avatar name={l.full_name} src={l.profile_picture} size="sm" />
                                <div>
                                    <strong className="block text-sm text-ink">{l.full_name || "Student"}</strong>
                                    <span className="text-xs text-ink-muted">{l.department || "Unisphere"}</span>
                                </div>
                            </button>
                        ))
                    ) : (
                        <p className="text-sm text-ink-muted m-0">No likes yet.</p>
                    )}
                </div>
            </ModalDialog>

            {/* SUB-MODALS */}
            <CreateEventModal
                open={eventModalOpen}
                onOpenChange={setEventModalOpen}
                onCreated={async () => {
                    await loadEvents();
                    if (view !== "events") await navigate("events");
                    toast("Event created.", "success");
                }}
            />

            <CreateClubModal
                open={clubModalOpen}
                onOpenChange={setClubModalOpen}
                onCreated={async () => {
                    await loadClubs();
                    toast("Club created.", "success");
                }}
            />

            <CreateLostFoundModal
                open={lfModalOpen}
                onOpenChange={setLfModalOpen}
                onCreated={async () => {
                    await loadLostFound();
                    toast("Report submitted.", "success");
                }}
            />

            <EditProfileModal
                open={editProfileOpen}
                focusField={editFocusField}
                onOpenChange={setEditProfileOpen}
                user={user}
                onSaved={async updated => {
                    setUser(updated);
                    applyUserPreferences(updated);
                    setPosts(prev =>
                        prev.map(p =>
                            p.user_id === updated.id
                                ? { ...p, full_name: updated.fullName, profile_picture: updated.profilePicture, department: updated.department }
                                : p
                        )
                    );
                    if (view === "profile" && profileUserId === updated.id) await loadProfile(updated.id);
                    toast("Profile updated.", "success");
                }}
            />

            <SettingsModal
                open={settingsOpen}
                onOpenChange={setSettingsOpen}
                user={user}
                onSaved={updated => {
                    setUser(updated);
                    applyUserPreferences(updated);
                }}
            />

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

/* =====================================================
   MODALS: EVENT, CLUB, LOST & FOUND, EDIT PROFILE
===================================================== */

function CreateEventModal({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: () => void }) {
    const [title, setTitle] = useState("");
    const [eventDate, setEventDate] = useState("");
    const [eventTime, setEventTime] = useState("");
    const [location, setLocation] = useState("");
    const [description, setDescription] = useState("");
    const [err, setErr] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setErr(null);
        setBusy(true);
        const res = await api("/api/events", {
            method: "POST",
            body: { title, event_date: eventDate, event_time: eventTime, location, description }
        });
        setBusy(false);
        if (!res.ok || !res.data.success) {
            setErr(res.data.message || "Could not create event.");
            return;
        }
        setTitle(""); setEventDate(""); setEventTime(""); setLocation(""); setDescription("");
        onOpenChange(false);
        onCreated();
    };

    return (
        <ModalDialog open={open} onOpenChange={onOpenChange} title="Create Campus Event">
            <form onSubmit={submit} className="flex flex-col gap-3.5">
                <div>
                    <label htmlFor="evTitle" className="block text-xs font-bold mb-1">Event Title</label>
                    <input id="evTitle" required maxLength={120} value={title} onChange={e => setTitle(e.target.value)} className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label htmlFor="evDate" className="block text-xs font-bold mb-1">Date</label>
                        <input id="evDate" type="date" required value={eventDate} onChange={e => setEventDate(e.target.value)} className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                    </div>
                    <div>
                        <label htmlFor="evTime" className="block text-xs font-bold mb-1">Time</label>
                        <input id="evTime" type="time" value={eventTime} onChange={e => setEventTime(e.target.value)} className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                    </div>
                </div>
                <div>
                    <label htmlFor="evLoc" className="block text-xs font-bold mb-1">Venue / Location</label>
                    <input id="evLoc" maxLength={120} value={location} onChange={e => setLocation(e.target.value)} placeholder="e.g., Main Auditorium" className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                </div>
                <div>
                    <label htmlFor="evDesc" className="block text-xs font-bold mb-1">Description</label>
                    <textarea id="evDesc" required maxLength={600} rows={3} value={description} onChange={e => setDescription(e.target.value)} className="w-full p-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                </div>
                {err && <div className="rounded-xl border border-crimson/35 bg-crimson-soft px-3 py-2 text-xs text-crimson">{err}</div>}
                <div className="flex justify-end gap-2 pt-2">
                    <button type="button" onClick={() => onOpenChange(false)} className="btn-press min-h-[38px] px-4 rounded-xl border border-rule-strong text-xs font-semibold cursor-pointer">Cancel</button>
                    <button type="submit" disabled={busy} className="btn-press min-h-[38px] px-5 rounded-xl bg-cobalt text-xs font-semibold text-surface cursor-pointer">{busy ? "Saving..." : "Create Event"}</button>
                </div>
            </form>
        </ModalDialog>
    );
}

function CreateClubModal({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: () => void }) {
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [err, setErr] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setErr(null);
        setBusy(true);
        const res = await api("/api/clubs", { method: "POST", body: { name, description } });
        setBusy(false);
        if (!res.ok || !res.data.success) {
            setErr(res.data.message || "Could not create club.");
            return;
        }
        setName(""); setDescription("");
        onOpenChange(false);
        onCreated();
    };

    return (
        <ModalDialog open={open} onOpenChange={onOpenChange} title="Create Student Club">
            <form onSubmit={submit} className="flex flex-col gap-3.5">
                <div>
                    <label htmlFor="clubName" className="block text-xs font-bold mb-1">Club Name</label>
                    <input id="clubName" required maxLength={100} value={name} onChange={e => setName(e.target.value)} className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                </div>
                <div>
                    <label htmlFor="clubDesc" className="block text-xs font-bold mb-1">Description</label>
                    <textarea id="clubDesc" maxLength={400} rows={3} value={description} onChange={e => setDescription(e.target.value)} className="w-full p-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                </div>
                {err && <div className="rounded-xl border border-crimson/35 bg-crimson-soft px-3 py-2 text-xs text-crimson">{err}</div>}
                <div className="flex justify-end gap-2 pt-2">
                    <button type="button" onClick={() => onOpenChange(false)} className="btn-press min-h-[38px] px-4 rounded-xl border border-rule-strong text-xs font-semibold cursor-pointer">Cancel</button>
                    <button type="submit" disabled={busy} className="btn-press min-h-[38px] px-5 rounded-xl bg-cobalt text-xs font-semibold text-surface cursor-pointer">{busy ? "Creating..." : "Create Club"}</button>
                </div>
            </form>
        </ModalDialog>
    );
}

function CreateLostFoundModal({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: () => void }) {
    const [itemType, setItemType] = useState<"lost" | "found">("lost");
    const [title, setTitle] = useState("");
    const [location, setLocation] = useState("");
    const [description, setDescription] = useState("");
    const [contact, setContact] = useState("");
    const [err, setErr] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setErr(null);
        setBusy(true);
        const res = await api("/api/lost-found", {
            method: "POST",
            body: { item_type: itemType, title, location, description, contact }
        });
        setBusy(false);
        if (!res.ok || !res.data.success) {
            setErr(res.data.message || "Could not submit report.");
            return;
        }
        setTitle(""); setLocation(""); setDescription(""); setContact("");
        onOpenChange(false);
        onCreated();
    };

    return (
        <ModalDialog open={open} onOpenChange={onOpenChange} title="Report Lost or Found Item">
            <form onSubmit={submit} className="flex flex-col gap-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label htmlFor="lfType" className="block text-xs font-bold mb-1">Report Type</label>
                        <select id="lfType" value={itemType} onChange={e => setItemType(e.target.value as "lost" | "found")} className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm">
                            <option value="lost">Lost item</option>
                            <option value="found">Found item</option>
                        </select>
                    </div>
                    <div>
                        <label htmlFor="lfLoc" className="block text-xs font-bold mb-1">Location</label>
                        <input id="lfLoc" maxLength={120} value={location} onChange={e => setLocation(e.target.value)} placeholder="e.g., Central Library" className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                    </div>
                </div>
                <div>
                    <label htmlFor="lfTitle" className="block text-xs font-bold mb-1">Item Name</label>
                    <input id="lfTitle" required maxLength={120} value={title} onChange={e => setTitle(e.target.value)} className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                </div>
                <div>
                    <label htmlFor="lfDesc" className="block text-xs font-bold mb-1">Description</label>
                    <textarea id="lfDesc" required maxLength={500} rows={3} value={description} onChange={e => setDescription(e.target.value)} className="w-full p-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                </div>
                <div>
                    <label htmlFor="lfContact" className="block text-xs font-bold mb-1">Contact Info (optional)</label>
                    <input id="lfContact" maxLength={120} value={contact} onChange={e => setContact(e.target.value)} placeholder="e.g., Library desk or email" className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                    <p className="text-xs text-ink-muted mt-1 mb-0">Contact details are visible only to approved Unisphere members.</p>
                </div>
                {err && <div className="rounded-xl border border-crimson/35 bg-crimson-soft px-3 py-2 text-xs text-crimson">{err}</div>}
                <div className="flex justify-end gap-2 pt-2">
                    <button type="button" onClick={() => onOpenChange(false)} className="btn-press min-h-[38px] px-4 rounded-xl border border-rule-strong text-xs font-semibold cursor-pointer">Cancel</button>
                    <button type="submit" disabled={busy} className="btn-press min-h-[38px] px-5 rounded-xl bg-cobalt text-xs font-semibold text-surface cursor-pointer">{busy ? "Submitting..." : "Submit Report"}</button>
                </div>
            </form>
        </ModalDialog>
    );
}

function EditProfileModal({
    open,
    focusField,
    onOpenChange,
    user,
    onSaved
}: {
    open: boolean;
    focusField?: string;
    onOpenChange: (o: boolean) => void;
    user: User;
    onSaved: (u: User) => void;
}) {
    const [fullName, setFullName] = useState(user.fullName || "");
    const [handle, setHandle] = useState(user.handle || "");
    const [department, setDepartment] = useState(user.department || "");
    const [course, setCourse] = useState(user.course || "");
    const [semester, setSemester] = useState(user.semester || "");
    const [section, setSection] = useState(user.section || "");
    const [bio, setBio] = useState(user.bio || "");
    const [interests, setInterests] = useState(user.interests || "");
    const [err, setErr] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (open) {
            setFullName(user.fullName || "");
            setHandle(user.handle || "");
            setDepartment(user.department || "");
            setCourse(user.course || "");
            setSemester(user.semester || "");
            setSection(user.section || "");
            setBio(user.bio || "");
            setInterests(user.interests || "");
            setErr(null);

            if (focusField) {
                const map: Record<string, string> = {
                    fullName: "epName",
                    academic: "epDept",
                    bio: "epBio",
                    interests: "epInterests"
                };
                const targetId = map[focusField];
                if (targetId) {
                    window.setTimeout(() => document.getElementById(targetId)?.focus(), 140);
                }
            }
        }
    }, [open, user, focusField]);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setErr(null);
        setBusy(true);
        const res = await api<{ user: User }>("/api/profile-setup", {
            method: "PATCH",
            body: { fullName, handle, department, course, semester, section, bio, interests }
        });
        setBusy(false);
        if (!res.ok || !res.data.success) {
            setErr(res.data.message || "Could not update profile.");
            return;
        }
        onOpenChange(false);
        onSaved(res.data.user);
    };

    return (
        <ModalDialog open={open} onOpenChange={onOpenChange} title="Edit Campus Profile">
            <form onSubmit={submit} className="flex flex-col gap-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label htmlFor="epName" className="block text-xs font-bold mb-1">Full Name</label>
                        <input id="epName" required value={fullName} onChange={e => setFullName(e.target.value)} className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                    </div>
                    <div>
                        <label htmlFor="epHandle" className="block text-xs font-bold mb-1">Handle (optional)</label>
                        <input id="epHandle" value={handle} onChange={e => setHandle(e.target.value)} placeholder="e.g., minaroy" className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm font-mono" />
                    </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label htmlFor="epDept" className="block text-xs font-bold mb-1">Department</label>
                        <input id="epDept" required value={department} onChange={e => setDepartment(e.target.value)} className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                    </div>
                    <div>
                        <label htmlFor="epCourse" className="block text-xs font-bold mb-1">Course</label>
                        <input id="epCourse" required value={course} onChange={e => setCourse(e.target.value)} className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                    </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label htmlFor="epSem" className="block text-xs font-bold mb-1">Semester</label>
                        <input id="epSem" required value={semester} onChange={e => setSemester(e.target.value)} className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                    </div>
                    <div>
                        <label htmlFor="epSec" className="block text-xs font-bold mb-1">Section</label>
                        <input id="epSec" required value={section} onChange={e => setSection(e.target.value)} className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                    </div>
                </div>
                <div>
                    <label htmlFor="epInterests" className="block text-xs font-bold mb-1">Campus Interests (comma-separated)</label>
                    <input id="epInterests" maxLength={240} value={interests} onChange={e => setInterests(e.target.value)} placeholder="Robotics, UI Design, Photography, Hackathons" className="w-full min-h-[40px] px-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                </div>
                <div>
                    <div className="flex justify-between mb-1">
                        <label htmlFor="epBio" className="text-xs font-bold">Bio</label>
                        <span className="font-mono text-[11px] text-ink-muted tabular-nums">{bio.length} / 300</span>
                    </div>
                    <textarea id="epBio" maxLength={300} rows={3} value={bio} onChange={e => setBio(e.target.value)} className="w-full p-3 rounded-xl border border-rule-strong bg-surface text-sm" />
                </div>
                {err && <div className="rounded-xl border border-crimson/35 bg-crimson-soft px-3 py-2 text-xs text-crimson">{err}</div>}
                <div className="flex justify-end gap-2 pt-2">
                    <button type="button" onClick={() => onOpenChange(false)} className="btn-press min-h-[38px] px-4 rounded-xl border border-rule-strong text-xs font-semibold cursor-pointer">Cancel</button>
                    <button type="submit" disabled={busy} className="btn-press min-h-[38px] px-5 rounded-xl bg-cobalt text-xs font-semibold text-surface cursor-pointer">{busy ? "Saving..." : "Save Profile"}</button>
                </div>
            </form>
        </ModalDialog>
    );
}
