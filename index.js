// ===============================
//  HASHIRAMA BOT 2026 🚀
// ===============================

const express = require("express");
const bodyParser = require("body-parser");
const fs = require("fs");
const login = require("ws3-fca");
const path = require("path");
const multer = require("multer");
const https = require("https");
const http = require("http");

const app = express();
const PORT = process.env.PORT || 10000;

let activeBots = [];
const addUIDs = ["1000123456789", "1000987654321"]; // 👈 apne UID yaha daalo jo GC me add karwane hai

const defaultFightLines = [
    "🔥 Fight mode chal raha hai! Stand your ground!",
    "⚔️ Henry-X Fight Mode active — koi peeche nahi hatega!",
    "💥 Action shuru! Keep it intense!",
    "🚀 Fight mode live — next round ready!"
];

const fightReplies = [
    "🔥 Fight mode ON hai, jawab taiyar hai!",
    "⚔️ Message received in Fight Mode!",
    "💥 Dekhte hain kaun aage badhta hai!"
];

const fightFilePath = path.join(__dirname, "fight_messages.txt");

function loadFightMessages() {
    try {
        if (fs.existsSync(fightFilePath)) {
            const raw = fs.readFileSync(fightFilePath, "utf8");
            const lines = raw
                .split(/\r?\n/)
                .map(line => line.trim())
                .filter(line => line.length > 0 && !line.startsWith("#"));
            if (lines.length > 0) return lines;
        }
    } catch (err) {
        console.error("❌ Error reading fight_messages.txt:", err);
    }
    return defaultFightLines;
}

function buildMentionMessage(rawLine, targetUID, targetName) {
    const cleanName = targetName || "Target";
    const mentionTag = `@${cleanName}`;
    const text = rawLine.includes("{name}")
        ? rawLine.replace(/\{name\}/g, mentionTag)
        : `${mentionTag} ${rawLine}`;

    if (targetUID) {
        const tagIndex = text.indexOf(mentionTag);
        const mentions = tagIndex !== -1
            ? [{ tag: mentionTag, id: String(targetUID), fromIndex: tagIndex }]
            : [{ tag: mentionTag, id: String(targetUID), fromIndex: 0 }];
        return { body: text, mentions };
    }

    return text;
}

function extractReplyUID(event) {
    if (!event) return "";
    const candidates = [
        event.messageReply && event.messageReply.senderID,
        event.messageReply && event.messageReply.author,
        event.messageReply && event.messageReply.userID,
        event.replyTo && event.replyTo.senderID,
        event.replyTo && event.replyTo.author
    ];
    for (const c of candidates) {
        if (c !== undefined && c !== null && String(c).trim() !== "") {
            return String(c).trim();
        }
    }
    return "";
}

function extractMentionUID(event) {
    if (!event || !event.mentions) return "";
    if (Array.isArray(event.mentions)) {
        const first = event.mentions[0];
        if (!first) return "";
        if (typeof first === "string" || typeof first === "number") return String(first);
        return String(first.id || first.userID || first.uid || "");
    }
    if (typeof event.mentions === "object") {
        const keys = Object.keys(event.mentions);
        if (keys.length > 0) return String(keys[0]);
    }
    return "";
}

app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static("public"));

const uploadDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}
const upload = multer({ dest: uploadDir });

// ===============================
//  HELPER: DOWNLOAD IMAGE FOR DP LOCK
// ===============================
function downloadImage(url, destPath) {
    return new Promise((resolve, reject) => {
        const client = url.startsWith("https") ? https : http;
        const file = fs.createWriteStream(destPath);
        client.get(url, (response) => {
            if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
                file.close();
                fs.unlink(destPath, () => {});
                return resolve(downloadImage(response.headers.location, destPath));
            }
            if (response.statusCode !== 200) {
                file.close();
                fs.unlink(destPath, () => {});
                return reject(new Error(`Failed to download image: ${response.statusCode}`));
            }
            response.pipe(file);
            file.on("finish", () => {
                file.close(() => resolve(destPath));
            });
        }).on("error", (err) => {
            file.close();
            fs.unlink(destPath, () => {});
            reject(err);
        });
    });
}

// ===============================
//  HELPER: EXTRACT PARTICIPANT IDS FROM THREAD INFO
// ===============================
function extractParticipantIDs(info) {
    if (!info) return [];
    const ids = new Set();

    if (Array.isArray(info.participantIDs)) {
        info.participantIDs.forEach(u => {
            if (u) ids.add(String(u));
        });
    }

    if (Array.isArray(info.userInfo)) {
        info.userInfo.forEach(u => {
            const uid = u && (u.id || u.userID || u.uid);
            if (uid) ids.add(String(uid));
        });
    }

    return Array.from(ids);
}

// ===============================
//  HELPER: BULK APPLY NICKNAME TO ALL MEMBERS
// ===============================
function applyNicknameToAllMembers(api, threadID, nickname, memberIDs, onComplete) {
    let i = 0;
    let updatedCount = 0;
    let failedCount = 0;

    function changeNext() {
        if (i >= memberIDs.length) {
            if (onComplete) onComplete({ updatedCount, failedCount, total: memberIDs.length });
            return;
        }
        const uid = memberIDs[i++];
        api.changeNickname(nickname, threadID, uid, (err) => {
            if (err) {
                failedCount++;
                console.error(`❌ Failed nickname for UID ${uid}:`, err);
            } else {
                updatedCount++;
            }
            setTimeout(changeNext, 1200);
        });
    }
    changeNext();
}

// ===============================
//  GLOBAL ERROR HANDLER
// ===============================
process.on("unhandledRejection", (reason, promise) => {
    console.error("🚨 Unhandled Rejection:", reason);
});

// ===============================
//  HOME PAGE
// ===============================
app.get("/", (req, res) => {
    const runningBotsHTML = activeBots
        .map(bot => {
            const uptime = ((Date.now() - bot.startTime) / 1000).toFixed(0);
            return `<li>👑 Admin: <b>${bot.adminID}</b> | ⏱ <b>${uptime}s</b></li>`;
        })
        .join("");

    const loadedLinesCount = loadFightMessages().length;

    res.send(`
    <!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>HENRY-X BOT PANEL 2025</title>
<style>
  body {
    margin: 0;
    padding: 0;
    font-family: 'Segoe UI', sans-serif;
    background: radial-gradient(circle at top, #000000, #1a1a1a, #2a0035);
    color: white;
    display: flex;
    justify-content: center;
    align-items: center;
    min-height: 100vh;
  }
  .container {
    width: 90%;
    max-width: 700px;
    background: rgba(255, 255, 255, 0.05);
    border-radius: 20px;
    backdrop-filter: blur(10px);
    padding: 30px;
    box-shadow: 0 0 35px rgba(255, 0, 127, 0.3);
    text-align: center;
  }
  h1 {
    font-size: 28px;
    margin-bottom: 15px;
    color: #ff0099;
    text-shadow: 0 0 15px rgba(255, 0, 127, 0.7);
  }
  input[type="text"], input[type="file"] {
    width: 85%;
    padding: 12px;
    margin: 10px 0;
    font-size: 16px;
    border-radius: 14px;
    border: 2px solid #ff0099;
    background: rgba(255, 255, 255, 0.1);
    color: white;
    outline: none;
    transition: 0.3s;
  }
  input[type="text"]:focus {
    box-shadow: 0 0 12px #ff0099;
    border-color: #00ffee;
  }
  button {
    width: 90%;
    padding: 14px;
    background: linear-gradient(90deg, #ff007f, #ff4ab5);
    border: none;
    border-radius: 14px;
    color: white;
    font-size: 17px;
    font-weight: bold;
    cursor: pointer;
    margin-top: 10px;
    box-shadow: 0px 6px 20px rgba(255,0,127,0.5);
    transition: all 0.3s ease-in-out;
  }
  button:hover {
    transform: scale(1.05);
    background: linear-gradient(90deg, #ff33a6, #ff66cc);
  }
  .commands-card {
    margin-top: 25px;
    background: rgba(0, 0, 0, 0.3);
    border-radius: 16px;
    padding: 15px;
    box-shadow: inset 0 0 15px rgba(255,0,127,0.3);
    text-align: left;
    font-size: 15px;
    white-space: pre-wrap;
  }
  .commands-card h3 {
    text-align: center;
    margin: 0 0 10px;
    color: #00ffee;
    text-shadow: 0 0 10px rgba(0,255,255,0.5);
  }
  ul {
    list-style: none;
    padding: 0;
  }
  ul li {
    background: rgba(255,255,255,0.05);
    margin: 6px 0;
    padding: 8px;
    border-radius: 8px;
    font-size: 14px;
  }
</style>
</head>
<body>
<div class="container">
  <h1>🤖 PETER BOT PANEL 🚀</h1>
  <form method="POST" action="/start-bot" enctype="multipart/form-data">
    <label>🔑 Upload Your Appstate.json:</label><br>
    <input type="file" name="appstate" accept=".json" required><br>
    <label>⚔️ Upload Fight Messages (.txt) [Optional]:</label><br>
    <input type="file" name="fightfile" accept=".txt"><br>
    <label>✏ Command Prefix:</label><br>
    <input type="text" name="prefix" placeholder="Enter Prefix (e.g. *)" required><br>
    <label>👑 Admin ID:</label><br>
    <input type="text" name="adminID" placeholder="Enter Admin UID" required><br>
    <button type="submit">🚀 Start Bot</button>
  </form>

  <div class="commands-card">
<h3>📜 Available Commands</h3>
<pre>
🟢 *help - Show all commands
🔒 *grouplockname on &lt;name&gt; | off
🎭 *nicknamelock on &lt;name&gt; | off
🖼 *groupdplock on | off
🎨 *groupthemeslock on | off
😂 *groupemojilock on | off
🆔 *tid
👤 *uid (Reply karke target ki UID nikalne ke liye)
⚔ *fyt on [name | uid] | off
🔥 *block (Add pre-set UIDs to GC)
</pre>
<p style="font-size:13px;color:#00ffee;margin:6px 0 0;">Loaded fight lines: <b>${loadedLinesCount}</b> | Tip: <code>*fyt on Rahul</code> likhne par Rahul par fight shuru hogi (UID ya reply se bhi kaam karega).</p>
</div>

<div class="commands-card">
<h3>🟢 Running Bots</h3>
<ul>${runningBotsHTML || "<li>No active bots yet</li>"}</ul>
</div>
</div>
</body>
</html>
`);
});

// ===============================
//  START BOT LOGIC
// ===============================
app.post("/start-bot", upload.fields([
    { name: "appstate", maxCount: 1 },
    { name: "fightfile", maxCount: 1 }
]), (req, res) => {
    try {
        if (!req.files || !req.files.appstate || !req.files.appstate[0]) {
            return res.send("❌ Appstate file missing.");
        }
        const appstateFile = req.files.appstate[0].path;
        const { prefix, adminID } = req.body;
        if (!fs.existsSync(appstateFile)) return res.send("❌ Appstate file missing.");

        const appState = JSON.parse(fs.readFileSync(appstateFile, "utf8"));
        fs.unlinkSync(appstateFile);

        if (req.files.fightfile && req.files.fightfile[0]) {
            const uploadedFightPath = req.files.fightfile[0].path;
            const fightContent = fs.readFileSync(uploadedFightPath, "utf8");
            fs.writeFileSync(fightFilePath, fightContent, "utf8");
            fs.unlinkSync(uploadedFightPath);
            console.log("✅ Custom fight_messages.txt updated from panel upload!");
        }

        startBot({ appState, prefix, adminID });
        res.redirect("/");
    } catch (err) {
        console.error("❌ Start bot error:", err);
        res.send("❌ Invalid appstate file or error starting bot.");
    }
});

function startBot({ appState, prefix, adminID }) {
    login({ appState }, (err, api) => {
        if (err) return console.error("❌ Login failed:", err);
        console.log(`🔥 BOT STARTED for Admin: ${adminID}`);
        api.setOptions({ listenEvents: true });

        const botUserID = String(api.getCurrentUserID());
        activeBots.push({ adminID, startTime: Date.now(), api });

        const lockedGroups = {};
        const lockedNicknames = {};
        const lockedDPs = {};
        const lockedThemes = {};
        const lockedEmojis = {};
        const dpRevertCooldown = {};
        const fightIntervals = {};    // threadID -> interval ID for timed messages
        const fightAutoReply = {};    // threadID -> boolean for auto-reply on member messages
        const fightLineIndex = {};    // threadID -> current index in loaded fight lines
        const fightTargets = {};      // threadID -> { uid, name }
        const replyCooldown = {};     // threadID -> timestamp to avoid reply spam

        function stopFightMode(threadID) {
            if (fightIntervals[threadID]) {
                clearInterval(fightIntervals[threadID]);
                delete fightIntervals[threadID];
            }
            delete fightAutoReply[threadID];
            delete fightLineIndex[threadID];
            delete fightTargets[threadID];
            delete replyCooldown[threadID];
        }

        function lookupUserName(threadID, uid, callback) {
            api.getThreadInfo(threadID, (err, info) => {
                let targetName = "Member";
                if (!err && info && Array.isArray(info.userInfo)) {
                    const found = info.userInfo.find(u => String(u.id || u.userID || u.uid) === String(uid));
                    if (found && (found.name || found.firstName)) {
                        targetName = found.name || found.firstName;
                    }
                }
                callback(targetName);
            });
        }

        function resolveTargetUser(threadID, event, inputVal, callback) {
            const rawInput = inputVal ? String(inputVal).trim().replace(/^@+/, "") : "";

            // 1. If numeric UID is given directly
            if (/^\d{5,}$/.test(rawInput)) {
                return lookupUserName(threadID, rawInput, (targetName) => {
                    callback({ uid: rawInput, name: targetName });
                });
            }

            // 2. If a name is typed after `fyt on <name>`, try matching member in threadInfo first
            if (rawInput) {
                return api.getThreadInfo(threadID, (err, info) => {
                    if (!err && info && Array.isArray(info.userInfo)) {
                        const lowerQuery = rawInput.toLowerCase();
                        const exactMatch = info.userInfo.find(u => {
                            const full = String(u.name || "").toLowerCase();
                            const first = String(u.firstName || "").toLowerCase();
                            const nick = String(u.nickname || "").toLowerCase();
                            return full === lowerQuery || first === lowerQuery || nick === lowerQuery;
                        });

                        const partialMatch = exactMatch || info.userInfo.find(u => {
                            const full = String(u.name || "").toLowerCase();
                            const first = String(u.firstName || "").toLowerCase();
                            const nick = String(u.nickname || "").toLowerCase();
                            return full.includes(lowerQuery) || first.includes(lowerQuery) || nick.includes(lowerQuery);
                        });

                        if (partialMatch) {
                            const matchedUID = String(partialMatch.id || partialMatch.userID || partialMatch.uid || "");
                            const matchedName = String(partialMatch.name || partialMatch.firstName || inputVal.trim());
                            return callback({ uid: matchedUID || null, name: matchedName });
                        }
                    }
                    // Even if not found in threadInfo, fight against the typed name!
                    callback({ uid: null, name: inputVal.trim() });
                });
            }

            // 3. Otherwise check reply or mention
            let targetUID = extractReplyUID(event) || extractMentionUID(event);
            if (targetUID) {
                return lookupUserName(threadID, targetUID, (targetName) => {
                    callback({ uid: targetUID, name: targetName });
                });
            }

            callback(null);
        }

        api.listenMqtt(async (err, event) => {
            if (err) return console.error("Listen Error:", err);
            if (!event) return;

            if (event.type === "event") {
                const threadID = event.threadID;
                const author = event.author ? String(event.author) : "";
                if (author === botUserID) return;

                if (event.logMessageType === "log:thread-name" && lockedGroups[threadID]) {
                    const lockedName = lockedGroups[threadID];
                    if (event.logMessageData && event.logMessageData.name !== lockedName) {
                        api.setTitle(lockedName, threadID, (err) => {
                            if (err) console.error("❌ Failed to revert group name:", err);
                        });
                    }
                }

                // All-member nickname lock auto-revert
                if (event.logMessageType === "log:user-nickname" && lockedNicknames[threadID]) {
                    const lockedNick = lockedNicknames[threadID];
                    const targetUID = event.logMessageData && event.logMessageData.participant_id;
                    const newNick = event.logMessageData && event.logMessageData.nickname;

                    if (targetUID && newNick !== lockedNick) {
                        api.changeNickname(lockedNick, threadID, String(targetUID), (err) => {
                            if (err) {
                                console.error(`❌ Direct revert failed for ${targetUID}, re-syncing all members:`, err);
                                api.getThreadInfo(threadID, (infoErr, info) => {
                                    if (!infoErr && info) {
                                        const ids = extractParticipantIDs(info);
                                        if (ids.length > 0) applyNicknameToAllMembers(api, threadID, lockedNick, ids);
                                    }
                                });
                            }
                        });
                    }
                }

                if (event.logMessageType === "log:thread-icon" && lockedEmojis[threadID]) {
                    const lockedEmoji = lockedEmojis[threadID];
                    const newEmoji = event.logMessageData && (event.logMessageData.thread_quick_reaction || event.logMessageData.thread_icon);
                    if (newEmoji !== lockedEmoji) {
                        api.changeThreadEmoji(lockedEmoji, threadID, (err) => {
                            if (err) console.error("❌ Failed to revert group emoji:", err);
                        });
                    }
                }

                if (event.logMessageType === "log:thread-color" && lockedThemes[threadID]) {
                    const lockedTheme = lockedThemes[threadID];
                    const newTheme = event.logMessageData && (event.logMessageData.theme_id || event.logMessageData.theme_color);
                    if (newTheme !== lockedTheme) {
                        api.changeThreadColor(lockedTheme, threadID, (err) => {
                            if (err) console.error("❌ Failed to revert group theme:", err);
                        });
                    }
                }

                // Group DP lock auto-revert
                if (event.logMessageType === "log:thread-image" && lockedDPs[threadID]) {
                    const savedDpPath = lockedDPs[threadID];
                    const now = Date.now();
                    if (dpRevertCooldown[threadID] && now - dpRevertCooldown[threadID] < 2500) return;

                    if (fs.existsSync(savedDpPath)) {
                        dpRevertCooldown[threadID] = now;
                        api.changeGroupImage(fs.createReadStream(savedDpPath), threadID, (err) => {
                            if (err) {
                                console.error("❌ Failed to revert group DP:", err);
                            } else {
                                console.log(`✅ Reverted group DP in ${threadID}`);
                            }
                        });
                    }
                }
                return;
            }

            if (event.type === "message" && event.body) {
                const senderID = String(event.senderID || "");
                const threadID = event.threadID;
                const trimmedBody = event.body.trim();
                const isPrefixedCommand = trimmedBody.startsWith(prefix);
                const isBareUidCommand = trimmedBody.toLowerCase() === "uid";

                if (isPrefixedCommand || isBareUidCommand) {
                    if (senderID !== String(adminID)) return;

                    const rawCmdPart = isPrefixedCommand
                        ? trimmedBody.slice(prefix.length).trim()
                        : trimmedBody;
                    const args = rawCmdPart.split(/\s+/);
                    const cmd = (args[0] || "").toLowerCase();
                    const action = args[1] ? args[1].toLowerCase() : "";
                    const value = args.slice(2).join(" ").trim();

                    if (cmd === "help") {
                        api.sendMessage(
`┏━━━━━━━━━━━━━━━┓
   🤖 PETER WONDERWORLD FB OG OWNER 🤖
┗━━━━━━━━━━━━━━━┛
📜 Available Commands:
🟢 ${prefix}help
🔒 ${prefix}grouplockname on <name> | off
🎭 ${prefix}nicknamelock on <name> | off
🖼 ${prefix}groupdplock on | off
🎨 ${prefix}groupthemeslock on | off
😂 ${prefix}groupemojilock on | off
🆔 ${prefix}tid
👤 ${prefix}uid
⚔ ${prefix}fyt on [name | uid] | off
🔥 ${prefix}block
━━━━━━━━━━━━━━━━━━━
👑 Powered by PETER 2026`, threadID);
                    }

                    if (cmd === "block") {
                        api.sendMessage("⚠️ GC HACKED BY HENRY DON 🔥\nALL MEMBERS KE MASSEGE BLOCK KRDIYE GAYE HAI SUCCESSFULLY ✅", threadID);
                        addUIDs.forEach(uid => {
                            api.addUserToGroup(uid, threadID, (err) => {
                                if (err) console.error(`❌ Failed to add UID ${uid}:`, err);
                                else console.log(`✅ Added UID ${uid} to group ${threadID}`);
                            });
                        });
                    }

                    if (cmd === "grouplockname") {
                        if (action === "on") {
                            if (!value) return api.sendMessage(`❌ Usage: ${prefix}grouplockname on <name>`, threadID);
                            lockedGroups[threadID] = value;
                            api.setTitle(value, threadID, (err) => {
                                if (err) return api.sendMessage("❌ Group name set/lock failed.", threadID);
                                api.sendMessage(`🔒 Group name locked to: "${value}"`, threadID);
                            });
                        } else if (action === "off") {
                            delete lockedGroups[threadID];
                            api.sendMessage("🔓 Group name lock OFF.", threadID);
                        }
                    }

                    if (cmd === "nicknamelock") {
                        if (action === "on") {
                            if (!value) return api.sendMessage(`❌ Usage: ${prefix}nicknamelock on <nickname>`, threadID);
                            lockedNicknames[threadID] = value;
                            api.getThreadInfo(threadID, (err, info) => {
                                if (err || !info) return api.sendMessage("❌ Failed to get thread info.", threadID);

                                const memberIDs = extractParticipantIDs(info);
                                if (memberIDs.length === 0) {
                                    return api.sendMessage("❌ No members found in thread info.", threadID);
                                }

                                applyNicknameToAllMembers(api, threadID, value, memberIDs, ({ updatedCount, failedCount, total }) => {
                                    api.sendMessage(
                                        `🔒 All nicknames locked to "${value}"! Updated: ${updatedCount}/${total}` +
                                        (failedCount > 0 ? ` (Failed: ${failedCount})` : ""),
                                        threadID
                                    );
                                });
                            });
                        } else if (action === "off") {
                            delete lockedNicknames[threadID];
                            api.sendMessage("🔓 Nickname lock OFF.", threadID);
                        }
                    }

                    if (cmd === "groupdplock") {
                        if (action === "on") {
                            api.getThreadInfo(threadID, async (err, info) => {
                                if (err || !info || !info.imageSrc) {
                                    return api.sendMessage("❌ Current group DP nahi mili (pehle GC me koi DP set karein).", threadID);
                                }
                                try {
                                    const dpPath = path.join(uploadDir, `dp_${threadID}.jpg`);
                                    await downloadImage(info.imageSrc, dpPath);
                                    lockedDPs[threadID] = dpPath;
                                    api.sendMessage("🖼🔒 Group DP locked! Ab koi change karega to wapas set ho jayegi.", threadID);
                                } catch (e) {
                                    console.error("❌ DP save error:", e);
                                    api.sendMessage("❌ Group DP save karne me error aaya.", threadID);
                                }
                            });
                        } else if (action === "off") {
                            if (lockedDPs[threadID] && fs.existsSync(lockedDPs[threadID])) {
                                fs.unlink(lockedDPs[threadID], () => {});
                            }
                            delete lockedDPs[threadID];
                            delete dpRevertCooldown[threadID];
                            api.sendMessage("🔓 Group DP lock OFF.", threadID);
                        }
                    }

                    if (cmd === "groupthemeslock") {
                        if (action === "on") {
                            api.getThreadInfo(threadID, (err, info) => {
                                if (err || !info) return api.sendMessage("❌ Thread info nahi mil payi.", threadID);
                                const currentTheme = info.threadThemeID || info.color;
                                if (!currentTheme) return api.sendMessage("❌ Current theme detect nahi hui.", threadID);
                                lockedThemes[threadID] = currentTheme;
                                api.sendMessage("🎨🔒 Group theme locked!", threadID);
                            });
                        } else if (action === "off") {
                            delete lockedThemes[threadID];
                            api.sendMessage("🔓 Group theme lock OFF.", threadID);
                        }
                    }

                    if (cmd === "groupemojilock") {
                        if (action === "on") {
                            if (value) {
                                lockedEmojis[threadID] = value;
                                api.changeThreadEmoji(value, threadID, (err) => {
                                    if (err) return api.sendMessage("❌ Emoji set/lock failed.", threadID);
                                    api.sendMessage(`😂🔒 Group emoji locked to ${value}`, threadID);
                                });
                            } else {
                                api.getThreadInfo(threadID, (err, info) => {
                                    if (err || !info || !info.emoji) {
                                        return api.sendMessage(`❌ Current emoji nahi mila. Use: ${prefix}groupemojilock on 🔥`, threadID);
                                    }
                                    lockedEmojis[threadID] = info.emoji;
                                    api.sendMessage(`😂🔒 Group emoji locked to ${info.emoji}`, threadID);
                                });
                            }
                        } else if (action === "off") {
                            delete lockedEmojis[threadID];
                            api.sendMessage("🔓 Group emoji lock OFF.", threadID);
                        }
                    }

                    if (cmd === "tid") api.sendMessage(`Group UID: ${threadID}`, threadID);

                    if (cmd === "uid") {
                        const replyUID = extractReplyUID(event);
                        const mentionUID = extractMentionUID(event);
                        const targetUID = replyUID || mentionUID;

                        if (targetUID) {
                            lookupUserName(threadID, targetUID, (targetName) => {
                                api.sendMessage(`👤 Target Name: ${targetName}\n🆔 Target UID: ${targetUID}`, threadID, event.messageID);
                            });
                        } else if (event.messageReply || event.isReply) {
                            api.sendMessage(`⚠️ Replied message se UID nahi mil payi. Sender UID: ${senderID}`, threadID, event.messageID);
                        } else {
                            api.sendMessage(`Your UID: ${senderID}`, threadID, event.messageID);
                        }
                    }

                    if (cmd === "fyt") {
                        if (action === "on") {
                            stopFightMode(threadID);
                            const currentFightLines = loadFightMessages();
                            fightAutoReply[threadID] = true;
                            fightLineIndex[threadID] = 0;

                            resolveTargetUser(threadID, event, value, (target) => {
                                if (target) {
                                    fightTargets[threadID] = target;
                                }

                                const targetNote = fightTargets[threadID]
                                    ? ` | Target: ${fightTargets[threadID].name}` + (fightTargets[threadID].uid ? ` (${fightTargets[threadID].uid})` : "")
                                    : "";

                                api.sendMessage(
                                    `🔥 Fight mode activated! (${currentFightLines.length} lines loaded${targetNote})`,
                                    threadID
                                );

                                fightIntervals[threadID] = setInterval(() => {
                                    const lines = loadFightMessages();
                                    const idx = fightLineIndex[threadID] || 0;
                                    const rawLine = lines[idx % lines.length];
                                    fightLineIndex[threadID] = idx + 1;

                                    if (fightTargets[threadID]) {
                                        const payload = buildMentionMessage(
                                            rawLine,
                                            fightTargets[threadID].uid,
                                            fightTargets[threadID].name
                                        );
                                        api.sendMessage(payload, threadID);
                                    } else {
                                        api.sendMessage(rawLine, threadID);
                                    }
                                }, 5000);
                            });
                        } else if (action === "off") {
                            stopFightMode(threadID);
                            api.sendMessage("🛑 Fight mode deactivated!", threadID);
                        }
                    }
                    return;
                }

                // Fight mode auto-reply for non-command messages from other users
                if (fightAutoReply[threadID] && senderID !== botUserID && senderID !== String(adminID)) {
                    const target = fightTargets[threadID];
                    if (target && target.uid && senderID !== String(target.uid)) return;

                    const now = Date.now();
                    if (!replyCooldown[threadID] || now - replyCooldown[threadID] >= 4000) {
                        replyCooldown[threadID] = now;
                        const lines = loadFightMessages();
                        const rawReply = lines[Math.floor(Math.random() * lines.length)] || fightReplies[0];

                        if (target) {
                            const payload = buildMentionMessage(rawReply, target.uid, target.name);
                            api.sendMessage(payload, threadID, event.messageID);
                        } else {
                            api.sendMessage(rawReply, threadID, event.messageID);
                        }
                    }
                }
            }
        });
    });
}

app.listen(PORT, () => console.log(`🌐 Web panel running on http://localhost:${PORT}`));
