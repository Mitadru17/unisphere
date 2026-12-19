const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const { initializeSchema } = require("./database-schema");
const { storeUploadBuffer } = require("./media-storage");

const DEMO_STUDENT = "student@unisphere.example";
const DEMO_ADMIN = "admin@unisphere.example";

function isDemoWorkspace(db) {
    return Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'demo_workspace'").get()
        && db.prepare("SELECT id FROM demo_workspace WHERE id = 1").get());
}

function demoDatabasePath() {
    return process.env.DEMO_DB_PATH || path.join(process.env.DB_PATH ? path.dirname(process.env.DB_PATH) : __dirname, "jiscampus-demo.db");
}

function seedDemo(db) {
    const now = Date.now();
    const timestamp = minutes => new Date(now - minutes * 60000).toISOString().slice(0, 19).replace("T", " ");
    const date = days => new Date(now + days * 86400000).toISOString().slice(0, 10);
    const add = (sql, ...args) => Number(db.prepare(sql).run(...args).lastInsertRowid);
    const run = (sql, ...args) => db.prepare(sql).run(...args);
    const password = bcrypt.hashSync(crypto.randomBytes(32).toString("hex"), 10);
    const asset = (key, filename) => {
        storeUploadBuffer(db, key, fs.readFileSync(path.join(__dirname, "assets", filename)));
        return "/uploads/" + key;
    };
    db.transaction(() => {
        if (isDemoWorkspace(db)) return;
        const user = (email, id, name, department, course, semester, bio, status = "approved", admin = 0) =>
            add(`INSERT INTO users (email, student_id, password_hash, email_verified, account_status, is_admin, full_name,
                department, course, semester, section, bio, interests, handle, last_active_at)
                VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 'A', ?, ?, ?, ?)`,
                email, id, password, status, admin, name, department, course, semester, bio,
                "Campus life, projects, learning", email.split("@")[0].replaceAll(".", ""), now);
        const student = user(DEMO_STUDENT, "DEMO-STUDENT", "Ananya Sen", "Computer Science", "B.Tech", "5", "Building web projects and exploring campus clubs.");
        const admin = user(DEMO_ADMIN, "DEMO-ADMIN", "Campus Administrator", "Administration", "Staff", "1", "Demo campus administration.", "approved", 1);
        const ritwik = user("ritwik@unisphere.example", "DEMO-003", "Ritwik Das", "Computer Science", "B.Tech", "5", "Robotics, coding and hackathons.");
        const diya = user("diya@unisphere.example", "DEMO-004", "Diya Roy", "Management", "BBA", "3", "Photography and student events.");
        const arjun = user("arjun@unisphere.example", "DEMO-005", "Arjun Ghosh", "Electronics & Communication", "B.Tech", "7", "Electronics and quiz club.");
        const meera = user("meera@unisphere.example", "DEMO-006", "Meera Paul", "Computer Science", "BCA", "3", "First-year mentoring and design.");
        user("new-student@unisphere.example", "DEMO-007", "Ishita Bose", "Computer Science", "BCA", "1", "Excited to join the campus community.", "pending");
        user("application-review@unisphere.example", "DEMO-008", "Sayan Dutta", "Management", "BBA", "1", "Interested in entrepreneurship.", "rejected");

        const campus = asset("posts/demo-campus.jpg", "campus-1-1400.jpg");
        const corridor = asset("posts/demo-campus-life.jpg", "campus-2-960.jpg");
        const story = asset("stories/demo-campus-story.jpg", "campus-3-960.jpg");
        const campusVideo = asset("posts/demo-campus-tour.mp4", "demo-campus-tour.mp4");
        const videoStory = asset("stories/demo-campus-tour.mp4", "demo-campus-tour.mp4");
        const notes = Buffer.from("DSA Study Circle — revision outline\n1. Arrays and strings\n2. Stacks and queues\n3. Binary search\n4. Graph traversals (BFS / DFS)\n\nPractice: explain the approach, complexity and edge cases.\n");
        storeUploadBuffer(db, "files/demo-dsa-notes.txt", notes);
        const fileUrl = "/uploads/files/demo-dsa-notes.txt";
        const post = (owner, type, content, minutes, image = null, subject = null, file = null) =>
            add(`INSERT INTO posts (user_id, post_type, content, image_url, study_subject, attachment_url, attachment_name, attachment_mime,
                attachment_size, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                owner, type, content, image, subject, file, file ? "DSA Revision Notes.txt" : null, file ? "text/plain" : null,
                file ? notes.length : 0, timestamp(minutes), timestamp(minutes));
        const welcome = post(admin, "announcement", "Welcome to the Unisphere campus demo! 🎓 Explore club activities, student updates, shared notes and upcoming events.", 12, campus);
        const project = post(student, "post", "Our mini-project team is building a campus lost-and-found app. Looking for a teammate who enjoys UI design!", 24);
        const study = post(ritwik, "study", "DSA study circle notes are ready. We'll practice arrays, stacks and graph traversal together after class.", 39, null, "Data Structures & Algorithms", fileUrl);
        const photo = post(diya, "post", "A quiet afternoon around the Agarpara campus. What's your favourite place to study?", 65, corridor);
        const tour = post(meera, "post", "A quick look around the JIS campus for new students. 🎥", 82);
        run("UPDATE posts SET video_url = ? WHERE id = ?", campusVideo, tour);
        const hackathon = post(arjun, "announcement", "Campus hackathon practice: bring a project idea and form a team at the next coding club meetup.", 95);
        post(meera, "post", "First-year students: drop your department and favourite hobby. Let's meet new classmates!", 122);
        post(ritwik, "study", "Exam prep thread: share a topic you'd like the group to explain in the next session.", 178, null, "Exam preparation");
        post(diya, "post", "Photography club challenge this week: capture the details that make our campus feel like home.", 235);
        run("INSERT INTO campus_files (user_id, post_id, title, subject, file_url, original_name, mime_type, size_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", ritwik, study, "DSA Revision Notes", "Computer Science", fileUrl, "DSA Revision Notes.txt", "text/plain", notes.length);
        for (const [p, u] of [[welcome, student], [welcome, diya], [welcome, arjun], [project, ritwik], [project, diya], [study, student], [study, meera], [photo, student], [photo, arjun], [hackathon, ritwik]]) run("INSERT INTO post_likes (post_id, user_id) VALUES (?, ?)", p, u);
        for (const [p, u, body] of [[project, diya, "I'd love to help with the UI! Let's connect."], [project, ritwik, "I can help with the backend APIs."], [study, student, "Thanks for sharing these notes!"], [photo, meera, "This looks so peaceful."], [welcome, student, "Excited to explore the campus community!"]]) run("INSERT INTO post_comments (post_id, user_id, content) VALUES (?, ?, ?)", p, u, body);
        run("INSERT INTO saved_posts (post_id, user_id) VALUES (?, ?), (?, ?)", study, student, hackathon, student);
        run("INSERT INTO friendships (requester_id, addressee_id, status) VALUES (?, ?, 'accepted'), (?, ?, 'accepted'), (?, ?, 'pending')", student, ritwik, student, diya, arjun, student);

        const direct = add("INSERT INTO conversations (kind, direct_key, created_by, updated_at) VALUES ('direct', ?, ?, ?)", [student, ritwik].sort((a,b)=>a-b).join(":"), student, timestamp(7));
        const group = add("INSERT INTO conversations (kind, name, avatar_color, created_by, updated_at) VALUES ('group', 'Hackathon Prep Squad', '#5849E8', ?, ?)", student, timestamp(3));
        for (const [c, u, role] of [[direct, student, "member"], [direct, ritwik, "member"], [group, student, "owner"], [group, ritwik, "member"], [group, diya, "member"]]) run("INSERT INTO conversation_members (conversation_id, user_id, role) VALUES (?, ?, ?)", c, u, role);
        for (const [c, u, body, minutes] of [[direct, student, "Hey! Can we go through the DSA notes tomorrow?", 28], [direct, ritwik, "Absolutely, let's meet after class.", 18], [direct, ritwik, "I've uploaded the notes in the study resources tab.", 7], [group, student, "Everyone ready to brainstorm our hackathon idea?", 36], [group, diya, "I'll bring the design sketches!", 13], [group, ritwik, "I can set up the repo and backend.", 3]]) run("INSERT INTO messages (conversation_id, sender_id, body, created_at) VALUES (?, ?, ?, ?)", c, u, body, timestamp(minutes));

        const event = add("INSERT INTO events (title, description, event_date, event_time, location, created_by) VALUES (?, ?, ?, ?, ?, ?)", "Coding Club: Project Jam", "Bring a laptop and an idea. We'll form teams and build a prototype.", date(2), "15:30", "Computer Lab", ritwik);
        add("INSERT INTO events (title, description, event_date, event_time, location, created_by) VALUES (?, ?, ?, ?, ?, ?)", "Campus Photography Walk", "A relaxed photo walk for students of all departments.", date(4), "11:00", "Campus courtyard", diya);
        run("INSERT INTO event_rsvps (event_id, user_id) VALUES (?, ?), (?, ?)", event, student, event, diya);
        const club = add("INSERT INTO clubs (name, description, created_by, status, category, accent_color, members_can_post) VALUES (?, ?, ?, 'approved', 'Technology', '#5849E8', 1)", "JIS Coding Collective", "Weekly programming challenges, hackathons and peer-led project sessions.", student);
        const photos = add("INSERT INTO clubs (name, description, created_by, status, category, accent_color, members_can_post) VALUES (?, ?, ?, 'approved', 'Arts & Culture', '#C96A42', 1)", "Photography Society", "Explore campus life through photography and storytelling.", diya);
        add("INSERT INTO clubs (name, description, created_by, status, category, accent_color) VALUES (?, ?, ?, 'pending', 'Academic', '#258D73')", "Innovation & Entrepreneurship", "Student-led startup idea workshops and pitch practice.", arjun);
        for (const [c,u,role,status] of [[club,student,"creator","approved"], [club,ritwik,"member","approved"], [club,meera,"member","pending"], [photos,diya,"creator","approved"], [photos,student,"member","approved"]]) run("INSERT INTO club_members (club_id, user_id, role, status) VALUES (?, ?, ?, ?)", c,u,role,status);
        const channel = add("INSERT INTO club_channels (club_id, name, description, posting_mode, created_by) VALUES (?, 'General', 'Project discussions and updates', 'all_members', ?)", club, student);
        run("INSERT INTO club_channel_messages (channel_id, sender_id, content) VALUES (?, ?, ?), (?, ?, ?)", channel, student, "Welcome to the club! Share your latest coding project.", channel, ritwik, "Let's start a beginner-friendly Git workshop.");
        const clubPost = add("INSERT INTO club_posts (club_id, author_id, content, visibility, pinned) VALUES (?, ?, ?, 'public', 1)", club, student, "Project Jam this week — beginners welcome! Bring one idea and a laptop.");
        run("INSERT INTO club_post_likes (club_post_id, user_id) VALUES (?, ?)", clubPost, ritwik);
        run("INSERT INTO club_post_comments (club_post_id, user_id, content) VALUES (?, ?, ?)", clubPost, ritwik, "Count me in!");
        add("INSERT INTO lost_found (title, description, item_type, location, contact, created_by) VALUES (?, ?, 'lost', ?, ?, ?)", "Lost blue notebook", "A blue spiral notebook with DSA notes inside.", "Computer Lab", "Message Ritwik on Unisphere", ritwik);
        add("INSERT INTO lost_found (title, description, item_type, location, contact, created_by) VALUES (?, ?, 'found', ?, ?, ?)", "Found ID card holder", "A black lanyard and card holder, no personal details posted.", "Library entrance", "Message Ananya on Unisphere", student);
        add("INSERT INTO marketplace_listings (seller_id, title, description, price_inr, is_free, category, condition) VALUES (?, ?, ?, ?, 0, 'Books & Notes', 'Good')", arjun, "Engineering Mathematics textbook", "Used copy with clean pages. Ideal for semester revision.", 250);
        add("INSERT INTO marketplace_listings (seller_id, title, description, price_inr, is_free, category, condition) VALUES (?, ?, ?, 0, 1, 'Lab Gear', 'Like New')", student, "Spare breadboard", "Free to a student building an electronics project.");
        run("INSERT INTO stories (user_id, media_url, media_type, caption, created_at, expires_at) VALUES (?, ?, 'image', ?, ?, ?)", diya, story, "Campus photo walk.", now - 600000, now + 86400000);
        run("INSERT INTO stories (user_id, media_url, media_type, caption, created_at, expires_at) VALUES (?, ?, 'video', ?, ?, ?)", meera, videoStory, "A quick campus tour.", now - 120000, now + 86400000);
        run("INSERT INTO student_reviews (user_id, rating, title, body, public_consent, status) VALUES (?, 5, ?, ?, 1, 'approved'), (?, 4, ?, ?, 1, 'pending')", diya, "Supportive campus community", "The clubs and peer-learning activities make it easy to meet students from other departments.", ritwik, "Great project opportunities", "I'd love to see even more student-led workshops and hackathons.");
        for (const [actor, type, message, p] of [[diya,"comment","Diya Roy commented on your mini-project post.",project], [ritwik,"like","Ritwik Das liked your post.",project], [arjun,"friend_request","Arjun Ghosh sent you a friend request.",null], [meera,"club_request","Meera Paul requested to join JIS Coding Collective.",null], [diya,"friend_accept","Diya Roy accepted your friend request.",null]]) run("INSERT INTO notifications (user_id, actor_id, type, message, post_id) VALUES (?, ?, ?, ?, ?)", student, actor, type, message, p);
        run("INSERT INTO notifications (user_id, actor_id, type, message) VALUES (?, ?, 'club_request', ?)", admin, arjun, "Innovation & Entrepreneurship is awaiting club approval.");
        db.exec("CREATE TABLE demo_workspace (id INTEGER PRIMARY KEY CHECK (id = 1)); INSERT INTO demo_workspace VALUES (1)");
    }).immediate();
}

function openLocalDemoDatabase() {
    const Database = require("better-sqlite3");
    const db = new Database(demoDatabasePath());
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    initializeSchema(db);
    require("./realtime-schema").installRealtimeSchema(db);
    if (!isDemoWorkspace(db)) {
        if (db.prepare("SELECT id FROM users LIMIT 1").get()) throw new Error("Demo database must be empty.");
        seedDemo(db);
    }
    return db;
}

module.exports = { DEMO_STUDENT, DEMO_ADMIN, demoDatabasePath, isDemoWorkspace, openLocalDemoDatabase };
