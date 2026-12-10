// save as index.js
// npm install express ws axios fca-mafiya uuid

const fs = require('fs');
const express = require('express');
const wiegine = require('fca-mafiya');
const WebSocket = require('ws');
const axios = require('axios');
const { v4: uuidv4 } = require('uuid');

const app = express();
const PORT = process.env.PORT || 8080;

const TASKS_FILE = 'active_tasks.json';
const COOKIES_DIR = 'cookies';

if (!fs.existsSync(COOKIES_DIR)) {
    fs.mkdirSync(COOKIES_DIR, { recursive: true });
}

function parseLoginCredentials(rawCookie) {
    const trimmed = (rawCookie || '').trim();
    if (!trimmed) return null;
    try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
            return { appState: parsed };
        }
        if (parsed && Array.isArray(parsed.appState)) {
            return { appState: parsed.appState };
        }
    } catch (_) {
        // Raw cookie string fallback
    }
    return trimmed;
}

function loadTasks() {
    try {
        if (fs.existsSync(TASKS_FILE)) {
            const data = fs.readFileSync(TASKS_FILE, 'utf8');
            const tasksData = JSON.parse(data);
            const tasks = new Map();

            for (const [taskId, taskData] of Object.entries(tasksData)) {
                const task = new Task(taskId, taskData.userData);
                task.config = {
                    ...task.config,
                    ...taskData.config,
                    api: null,
                    running: true
                };
                task.messageData = taskData.messageData || task.messageData;
                task.stats = taskData.stats || task.stats;
                task.logs = taskData.logs || [];
                tasks.set(taskId, task);

                console.log(`🔥 Reloaded persistent task: ${taskId}`);

                setTimeout(() => {
                    if (task.config.running) {
                        task.start();
                    }
                }, 5000);
            }

            return tasks;
        }
    } catch (error) {
        console.error('Error loading tasks:', error);
    }
    return new Map();
}

function saveTasks() {
    try {
        const tasksData = {};
        for (const [taskId, task] of activeTasks.entries()) {
            if (task.config.running) {
                tasksData[taskId] = {
                    userData: task.userData,
                    config: { ...task.config, api: null },
                    messageData: task.messageData,
                    stats: task.stats,
                    logs: task.logs.slice(0, 50)
                };
            }
        }
        fs.writeFileSync(TASKS_FILE, JSON.stringify(tasksData, null, 2));
    } catch (error) {
        console.error('Error saving tasks:', error);
    }
}

function setupAutoRestart() {
    setInterval(() => {
        for (const [taskId, task] of activeTasks.entries()) {
            if (task.config.running && !task.healthCheck()) {
                console.log(`🔥 Auto-restarting stuck task: ${taskId}`);
                task.restart();
            }
        }
    }, 60000);
}

let activeTasks = new Map();

class Task {
    constructor(taskId, userData) {
        this.taskId = taskId;
        this.userData = userData;
        this.config = {
            prefix: '',
            delay: Number(userData.delay) || 5,
            running: false,
            api: null,
            repeat: true,
            lastActivity: Date.now(),
            restartCount: 0,
            maxRestarts: 1000
        };
        this.messageData = {
            threadID: String(userData.threadID || '').trim(),
            messages: [],
            currentIndex: 0,
            loopCount: 0
        };
        this.stats = {
            sent: 0,
            failed: 0,
            activeCookies: 0,
            loops: 0,
            restarts: 0,
            lastSuccess: null
        };
        this.logs = [];
        this.retryCount = 0;
        this.maxRetries = 50;
        this.initializeMessages(
            userData.messageContent || '',
            userData.hatersName || '',
            userData.lastHereName || ''
        );
    }

    initializeMessages(messageContent, hatersName, lastHereName) {
        const prefix = (hatersName || '').trim();
        const suffix = (lastHereName || '').trim();

        this.messageData.messages = String(messageContent || '')
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(line => line.length > 0)
            .map(message => [prefix, message, suffix].filter(Boolean).join(' '));

        this.addLog(`Loaded ${this.messageData.messages.length} formatted messages`);
    }

    addLog(message, messageType = 'info') {
        const logEntry = {
            time: new Date().toLocaleTimeString('en-IN'),
            message,
            type: messageType
        };
        this.logs.unshift(logEntry);
        if (this.logs.length > 100) {
            this.logs = this.logs.slice(0, 100);
        }

        this.config.lastActivity = Date.now();
        broadcastToTask(this.taskId, {
            type: 'log',
            message,
            messageType
        });
    }

    healthCheck() {
        return Date.now() - this.config.lastActivity < 300000;
    }

    async start() {
        if (this.config.running && this.config.api) {
            this.addLog('Task is already running', 'info');
            return true;
        }

        if (!this.userData.cookieContent || !String(this.userData.cookieContent).trim()) {
            this.addLog('Cookie content is empty', 'error');
            this.config.running = false;
            return false;
        }

        if (!this.messageData.messages || this.messageData.messages.length === 0) {
            this.addLog('No messages found in the uploaded file', 'error');
            this.config.running = false;
            return false;
        }

        this.config.running = true;
        this.retryCount = 0;

        try {
            const cookiePath = `${COOKIES_DIR}/cookie_${this.taskId}.txt`;
            fs.writeFileSync(cookiePath, this.userData.cookieContent, 'utf8');
            this.addLog('Cookie content saved', 'success');
        } catch (err) {
            this.addLog(`Failed to save cookie: ${err.message}`, 'error');
            this.config.running = false;
            return false;
        }

        this.addLog(`Starting task with ${this.messageData.messages.length} messages`);
        return this.initializeBot();
    }

    initializeBot() {
        return new Promise((resolve) => {
            const credentials = parseLoginCredentials(this.userData.cookieContent);
            if (!credentials) {
                this.addLog('Invalid cookie format', 'error');
                this.config.running = false;
                resolve(false);
                return;
            }

            wiegine.login(credentials, {
                logLevel: 'silent',
                forceLogin: true,
                selfListen: false
            }, (err, api) => {
                if (err || !api) {
                    this.addLog(`Login failed: ${err ? err.message : 'Unknown error'}`, 'error');

                    if (this.config.running && this.retryCount < this.maxRetries) {
                        this.retryCount++;
                        this.addLog(`Auto-retry login attempt ${this.retryCount}/${this.maxRetries} in 30 seconds...`, 'info');

                        setTimeout(() => {
                            if (this.config.running) {
                                this.initializeBot();
                            }
                        }, 30000);
                    } else if (this.retryCount >= this.maxRetries) {
                        this.addLog('Max login retries reached. Task paused.', 'error');
                        this.config.running = false;
                    }

                    resolve(false);
                    return;
                }

                this.config.api = api;
                this.stats.activeCookies = 1;
                this.retryCount = 0;
                this.addLog('Logged in successfully', 'success');

                this.setupApiErrorHandling(api);
                this.getGroupInfo(api, this.messageData.threadID);
                this.sendNextMessage(api);
                resolve(true);
            });
        });
    }

    setupApiErrorHandling(api) {
        if (api && typeof api.listen === 'function') {
            try {
                api.listen((err) => {
                    if (err) {
                        console.log(`🔥 Silent API error handled for task ${this.taskId}`);
                    }
                });
            } catch (_) {
                // Silent catch
            }
        }
    }

    getGroupInfo(api, threadID) {
        try {
            if (api && typeof api.getThreadInfo === 'function') {
                api.getThreadInfo(threadID, (err, info) => {
                    if (!err && info) {
                        this.addLog(`Target: ${info.name || 'Unknown'} (ID: ${threadID})`, 'info');
                    }
                });
            }
        } catch (_) {
            // Non-critical
        }
    }

    sendNextMessage(api) {
        if (!this.config.running || !api) return;

        if (this.messageData.currentIndex >= this.messageData.messages.length) {
            this.messageData.loopCount++;
            this.stats.loops = this.messageData.loopCount;
            this.addLog(`Loop #${this.messageData.loopCount} completed. Restarting.`, 'info');
            this.messageData.currentIndex = 0;
        }

        const message = this.messageData.messages[this.messageData.currentIndex];
        const currentIndex = this.messageData.currentIndex;
        const totalMessages = this.messageData.messages.length;

        this.sendMessageWithRetry(api, message, currentIndex, totalMessages);
    }

    sendMessageWithRetry(api, message, currentIndex, totalMessages, retryAttempt = 0) {
        if (!this.config.running) return;

        const maxSendRetries = 10;

        try {
            api.sendMessage(message, this.messageData.threadID, (err) => {
                const timestamp = new Date().toLocaleTimeString('en-IN');

                if (err) {
                    this.stats.failed++;

                    if (retryAttempt < maxSendRetries) {
                        this.addLog(`🔄 RETRY ${retryAttempt + 1}/${maxSendRetries} | Message ${currentIndex + 1}/${totalMessages}`, 'info');

                        setTimeout(() => {
                            this.sendMessageWithRetry(api, message, currentIndex, totalMessages, retryAttempt + 1);
                        }, 5000);
                    } else {
                        this.addLog(`❌ FAILED after ${maxSendRetries} retries | ${timestamp} | Message ${currentIndex + 1}/${totalMessages}`, 'error');
                        this.messageData.currentIndex++;
                        this.scheduleNextMessage(api);
                    }
                } else {
                    this.stats.sent++;
                    this.stats.lastSuccess = Date.now();
                    this.retryCount = 0;
                    this.addLog(`✅ SENT | ${timestamp} | Message ${currentIndex + 1}/${totalMessages} | Loop ${this.messageData.loopCount + 1}`, 'success');

                    this.messageData.currentIndex++;
                    this.scheduleNextMessage(api);
                }
            });
        } catch (sendError) {
            this.addLog(`🚨 CRITICAL: Send error - restarting bot: ${sendError.message}`, 'error');
            this.restart();
        }
    }

    scheduleNextMessage(api) {
        if (!this.config.running) return;

        setTimeout(() => {
            try {
                this.sendNextMessage(api);
            } catch (e) {
                this.addLog(`🚨 Error in message scheduler: ${e.message}`, 'error');
                this.restart();
            }
        }, (this.config.delay || 5) * 1000);
    }

    restart() {
        this.addLog('🔄 RESTARTING TASK...', 'info');
        this.stats.restarts++;
        this.config.restartCount++;
        this.config.api = null;
        this.stats.activeCookies = 0;

        setTimeout(() => {
            if (this.config.running && this.config.restartCount <= this.config.maxRestarts) {
                this.initializeBot();
            } else if (this.config.restartCount > this.config.maxRestarts) {
                this.addLog('🚨 MAX RESTARTS REACHED - Task stopped', 'error');
                this.config.running = false;
            }
        }, 10000);
    }

    stop() {
        console.log(`🔥 Stopping task: ${this.taskId}`);
        this.config.running = false;
        this.config.api = null;
        this.stats.activeCookies = 0;
        this.addLog('🛑 Task stopped by user - ID remains logged in', 'info');
        this.addLog('🔑 You can use same cookies again without relogin', 'info');

        try {
            const cookiePath = `${COOKIES_DIR}/cookie_${this.taskId}.txt`;
            if (fs.existsSync(cookiePath)) {
                fs.unlinkSync(cookiePath);
            }
        } catch (_) {
            // Ignore cleanup error
        }

        saveTasks();
        return true;
    }

    getDetails() {
        return {
            taskId: this.taskId,
            sent: this.stats.sent,
            failed: this.stats.failed,
            activeCookies: this.stats.activeCookies,
            loops: this.stats.loops,
            restarts: this.stats.restarts,
            logs: this.logs,
            running: this.config.running,
            uptime: this.config.lastActivity ? Date.now() - this.config.lastActivity : 0
        };
    }
}

process.on('uncaughtException', (error) => {
    console.log('Global error handler caught exception:', error.message);
});

process.on('unhandledRejection', (reason, promise) => {
    console.log('Global handler caught rejection at:', promise, 'reason:', reason);
});

function broadcastToTask(taskId, message) {
    if (!wss) return;

    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN && client.taskId === taskId) {
            try {
                client.send(JSON.stringify(message));
            } catch (_) {
                // Ignore
            }
        }
    });
}

const htmlControlPanel = `
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>BENAM COOKIE CONVO OFFLINE SERVER</title>
<style>
  * { box-sizing: border-box; font-family: Inter, system-ui, Arial, sans-serif; }
  html, body { height: 100%; margin: 0; background: #000; color: #cfcfcf; }
  body { background: linear-gradient(135deg, #1a0033 0%, #330033 50%, #660066 100%); overflow-y: auto; position: relative; }
  .rain-background { position: fixed; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none; z-index: -1; opacity: 0.3; }
  .raindrop { position: absolute; width: 2px; height: 15px; background: linear-gradient(transparent, #ff66cc, transparent); animation: fall linear infinite; }
  @keyframes fall { to { transform: translateY(100vh); } }
  header { padding: 18px 22px; display: flex; align-items: center; gap: 16px; border-bottom: 1px solid rgba(255, 255, 255, 0.1); background: linear-gradient(90deg, rgba(102, 0, 153, 0.6), rgba(153, 0, 102, 0.3)); backdrop-filter: blur(4px); }
  header h1 { margin: 0; font-size: 18px; color: #ff66cc; text-shadow: 0 0 8px rgba(255, 102, 204, 0.6); }
  header .sub { font-size: 12px; color: #cc99cc; margin-left: auto; }
  .container { max-width: 1200px; margin: 20px auto; padding: 20px; }
  .panel { background: rgba(40, 0, 60, 0.7); border: 1px solid rgba(255, 102, 204, 0.2); padding: 16px; border-radius: 10px; margin-bottom: 16px; box-shadow: 0 8px 30px rgba(102, 0, 153, 0.5); }
  label { font-size: 13px; color: #ff99cc; }
  .row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .full { grid-column: 1 / 3; }
  input[type="text"], input[type="number"], textarea, select { width: 100%; padding: 10px; border-radius: 8px; border: 1px solid rgba(255, 102, 204, 0.3); background: rgba(60, 0, 80, 0.6); color: #ffccff; outline: none; transition: all 0.3s ease; font-size: 14px; }
  input:focus, textarea:focus { box-shadow: 0 0 15px rgba(255, 102, 204, 0.8); border-color: #ff66cc; }
  input[type=file] { display: block; color: #ffccff; margin-top: 4px; }
  .controls { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 12px; }
  button { padding: 10px 14px; border-radius: 8px; border: 0; cursor: pointer; background: linear-gradient(45deg, #ff66cc, #cc00cc); color: white; font-weight: 600; box-shadow: 0 6px 18px rgba(255, 102, 204, 0.4); transition: all 0.3s ease; }
  button:hover { transform: translateY(-2px); box-shadow: 0 8px 20px rgba(255, 102, 204, 0.6); }
  button:disabled { opacity: .5; cursor: not-allowed; transform: none; }
  .log { height: 300px; overflow: auto; background: #1a0033; border-radius: 8px; padding: 12px; font-family: monospace; color: #ff66cc; border: 1px solid rgba(255, 102, 204, 0.2); font-size: 12px; }
  .task-id-box { background: linear-gradient(45deg, #660066, #990066); padding: 15px; border-radius: 10px; margin: 10px 0; border: 2px solid #ff66cc; text-align: center; }
  .task-id { font-size: 18px; font-weight: bold; color: #ffffff; word-break: break-all; }
  .stats { display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 10px; margin: 10px 0; }
  .stat-box { background: rgba(80, 0, 120, 0.6); padding: 10px; border-radius: 8px; text-align: center; border: 1px solid rgba(255, 102, 204, 0.3); }
  .stat-value { font-size: 20px; font-weight: bold; color: #ff66cc; }
  .stat-label { font-size: 12px; color: #cc99cc; }
  .message-item { border-left: 3px solid #ff66cc; margin: 5px 0; background: rgba(60, 0, 80, 0.3); padding: 8px; border-radius: 4px; }
  .success { color: #66ff66; }
  .error { color: #ff6666; }
  .info { color: #66ccff; }
  .tab-container { display: flex; gap: 10px; margin-bottom: 15px; }
  .tab { padding: 10px 20px; background: rgba(60, 0, 80, 0.6); border-radius: 8px; cursor: pointer; border: 1px solid rgba(255, 102, 204, 0.3); }
  .tab.active { background: linear-gradient(45deg, #ff66cc, #cc00cc); }
  .tab-content { display: none; }
  .tab-content.active { display: block; }
  small { color: #cc99cc; display: block; margin-top: 4px; }
  .auto-recovery-badge { background: linear-gradient(45deg, #00cc66, #00ff99); color: #003311; padding: 4px 8px; border-radius: 12px; font-size: 10px; font-weight: bold; margin-left: 8px; }
  .cookie-safety-badge { background: linear-gradient(45deg, #0066cc, #0099ff); color: #ffffff; padding: 4px 8px; border-radius: 12px; font-size: 10px; font-weight: bold; margin-left: 8px; }
  @media (max-width: 720px) {
    .row { grid-template-columns: 1fr; }
    .full { grid-column: auto; }
    .stats { grid-template-columns: 1fr 1fr; }
  }
</style>
</head>
<body>
  <div class="rain-background" id="rainBackground"></div>

  <header>
    <h1>🔥DISHA COOKIE CONVO OFFLINE SERVER
      <span class="auto-recovery-badge">AUTO-RECOVERY</span>
      <span class="cookie-safety-badge">COOKIE SAFE</span>
    </h1>
    <div class="sub">24/7 Non-Stop • No Auto-Logout • Reusable Cookies</div>
  </header>

  <div class="container">
    <div class="tab-container">
      <div class="tab active" data-tab="send" onclick="switchTab('send', this)">Send Messages</div>
      <div class="tab" data-tab="stop" onclick="switchTab('stop', this)">Stop Task</div>
      <div class="tab" data-tab="view" onclick="switchTab('view', this)">View Task Details</div>
    </div>

    <div id="send-tab" class="tab-content active">
      <div class="panel">
        <div style="display: flex; gap: 12px; align-items: flex-start; flex-wrap: wrap">
          <div>
            <div>
              <strong style="color: #ff99cc">Cookie option:</strong>
              <div class="cookie-opts">
                <label><input type="radio" name="cookie-mode" value="file" checked> Upload file</label>
                <label><input type="radio" name="cookie-mode" value="paste"> Paste cookies</label>
              </div>
            </div>

            <div id="cookie-file-wrap" style="margin-top: 8px">
              <label for="cookie-file">Upload cookie file (.txt or .json)</label>
              <input id="cookie-file" type="file" accept=".txt,.json,text/plain,application/json">
              <small id="cookie-file-info">Choose cookie file to upload</small>
            </div>

            <div id="cookie-paste-wrap" style="display: none; margin-top: 10px">
              <label for="cookie-paste">Paste cookies here</label>
              <textarea id="cookie-paste" rows="6" placeholder="Paste cookies JSON or raw text"></textarea>
              <small>Paste JSON appState or raw cookie string</small>
            </div>
          </div>

          <div style="min-width: 260px; flex: 1">
            <label for="haters-name">Hater's Name</label>
            <input id="haters-name" type="text" placeholder="Enter hater's name">
            <small>Added at the beginning of each message</small>

            <label for="thread-id" style="margin-top: 8px; display: block">Thread/Group ID</label>
            <input id="thread-id" type="text" placeholder="Enter thread/group ID">
            <small>Target thread/group ID</small>

            <label for="last-here-name" style="margin-top: 8px; display: block">Last Here Name</label>
            <input id="last-here-name" type="text" placeholder="Enter last here name">
            <small>Added at the end of each message</small>

            <div style="margin-top: 8px">
              <label for="delay">Delay (seconds)</label>
              <input id="delay" type="number" value="5" min="1">
              <small>Delay between messages</small>
            </div>
          </div>
        </div>

        <div class="row" style="margin-top: 12px">
          <div class="full">
            <label for="message-file">Messages File (.txt)</label>
            <input id="message-file" type="file" accept=".txt,text/plain">
            <small id="message-file-info">One message per line. Messages will loop when finished.</small>
          </div>

          <div class="full" style="margin-top: 12px">
            <div class="controls">
              <button id="start-btn">Start Sending</button>
              <div style="margin-left: auto; align-self: center; color: #ff99cc" id="status">Status: Ready</div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div id="stop-tab" class="tab-content">
      <div class="panel">
        <h3 style="margin-top: 0; color: #ff99cc">Stop Your Task</h3>
        <label for="stop-task-id">Enter Your Task ID</label>
        <input id="stop-task-id" type="text" placeholder="Paste your task ID here">
        <div class="controls" style="margin-top: 10px">
          <button id="stop-btn">Stop Task</button>
        </div>
        <div id="stop-result" style="margin-top: 10px; display: none;"></div>
      </div>
    </div>

    <div id="view-tab" class="tab-content">
      <div class="panel">
        <h3 style="margin-top: 0; color: #ff99cc">View Task Details</h3>
        <label for="view-task-id">Enter Your Task ID</label>
        <input id="view-task-id" type="text" placeholder="Paste your task ID here">
        <div class="controls" style="margin-top: 10px">
          <button id="view-btn">View Task Details</button>
        </div>

        <div id="task-details" style="display: none; margin-top: 20px">
          <div class="task-id-box">
            <div style="margin-bottom: 8px; color: #ffccff">YOUR TASK ID</div>
            <div class="task-id" id="detail-task-id"></div>
          </div>

          <div class="stats">
            <div class="stat-box">
              <div class="stat-value" id="detail-sent">0</div>
              <div class="stat-label">Messages Sent</div>
            </div>
            <div class="stat-box">
              <div class="stat-value" id="detail-failed">0</div>
              <div class="stat-label">Messages Failed</div>
            </div>
            <div class="stat-box">
              <div class="stat-value" id="detail-cookies">0</div>
              <div class="stat-label">Active Cookies</div>
            </div>
            <div class="stat-box">
              <div class="stat-value" id="detail-loops">0</div>
              <div class="stat-label">Loops Completed</div>
            </div>
            <div class="stat-box">
              <div class="stat-value" id="detail-restarts">0</div>
              <div class="stat-label">Auto-Restarts</div>
            </div>
          </div>

          <h4 style="color: #ff99cc; margin-top: 15px">Recent Messages:</h4>
          <div class="log" id="detail-log" style="height: 200px"></div>
        </div>
      </div>
    </div>

    <div class="panel">
      <h3 style="margin-top: 0; color: #ff99cc">Live Console Logs</h3>
      <div class="log" id="log-container"></div>
    </div>
  </div>

<script>
  function createRain() {
    const rainBg = document.getElementById('rainBackground');
    const drops = 50;
    for (let i = 0; i < drops; i++) {
      const drop = document.createElement('div');
      drop.className = 'raindrop';
      drop.style.left = Math.random() * 100 + 'vw';
      drop.style.animationDuration = (Math.random() * 2 + 1) + 's';
      drop.style.animationDelay = Math.random() * 2 + 's';
      rainBg.appendChild(drop);
    }
  }
  createRain();

  const socketProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let socket = new WebSocket(socketProtocol + '//' + location.host);

  const logContainer = document.getElementById('log-container');
  const statusDiv = document.getElementById('status');
  const startBtn = document.getElementById('start-btn');
  const stopBtn = document.getElementById('stop-btn');
  const viewBtn = document.getElementById('view-btn');
  const stopResultDiv = document.getElementById('stop-result');

  const cookieFileInput = document.getElementById('cookie-file');
  const cookiePaste = document.getElementById('cookie-paste');
  const cookieFileInfo = document.getElementById('cookie-file-info');
  const hatersNameInput = document.getElementById('haters-name');
  const threadIdInput = document.getElementById('thread-id');
  const lastHereNameInput = document.getElementById('last-here-name');
  const delayInput = document.getElementById('delay');
  const messageFileInput = document.getElementById('message-file');
  const messageFileInfo = document.getElementById('message-file-info');
  const stopTaskIdInput = document.getElementById('stop-task-id');
  const viewTaskIdInput = document.getElementById('view-task-id');

  const cookieFileWrap = document.getElementById('cookie-file-wrap');
  const cookiePasteWrap = document.getElementById('cookie-paste-wrap');

  let currentTaskId = null;
  let loadedMessageContent = '';
  let loadedCookieContent = '';

  function addLog(text, type = 'info') {
    const d = new Date().toLocaleTimeString();
    const div = document.createElement('div');
    div.className = 'message-item ' + type;
    div.innerHTML = '<span style="color: #cc99cc">[' + d + ']</span> ' + text;
    logContainer.appendChild(div);
    logContainer.scrollTop = logContainer.scrollHeight;
  }

  function readFileAsTextAsync(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(String(e.target.result || ''));
      reader.onerror = () => reject(new Error('Failed to read file: ' + file.name));
      reader.readAsText(file, 'UTF-8');
    });
  }

  messageFileInput.addEventListener('change', async () => {
    const file = messageFileInput.files[0];
    if (!file) {
      loadedMessageContent = '';
      messageFileInfo.textContent = 'One message per line. Messages will loop when finished.';
      return;
    }
    try {
      const text = await readFileAsTextAsync(file);
      loadedMessageContent = text;
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      messageFileInfo.textContent = 'Loaded ' + file.name + ' (' + lines.length + ' non-empty messages)';
      messageFileInfo.className = lines.length > 0 ? 'success' : 'error';
      addLog('Message file read: ' + file.name + ' -> ' + lines.length + ' messages', lines.length > 0 ? 'success' : 'error');
    } catch (err) {
      loadedMessageContent = '';
      messageFileInfo.textContent = err.message;
      messageFileInfo.className = 'error';
      addLog(err.message, 'error');
    }
  });

  cookieFileInput.addEventListener('change', async () => {
    const file = cookieFileInput.files[0];
    if (!file) {
      loadedCookieContent = '';
      cookieFileInfo.textContent = 'Choose cookie file to upload';
      return;
    }
    try {
      const text = await readFileAsTextAsync(file);
      loadedCookieContent = text;
      cookieFileInfo.textContent = 'Loaded ' + file.name + ' (' + text.trim().length + ' chars)';
      cookieFileInfo.className = text.trim().length > 0 ? 'success' : 'error';
    } catch (err) {
      loadedCookieContent = '';
      cookieFileInfo.textContent = err.message;
      cookieFileInfo.className = 'error';
    }
  });

  function bindSocketEvents(ws) {
    ws.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.type === 'log') {
          addLog(data.message, data.messageType || 'info');
        } else if (data.type === 'task_started') {
          currentTaskId = data.taskId;
          statusDiv.textContent = 'Status: Running (' + data.taskId.slice(0, 8) + '...)';
          showTaskIdBox(data.taskId);
          addLog('🚀 Task started with ID: ' + data.taskId, 'success');
        } else if (data.type === 'task_stopped') {
          if (data.taskId === currentTaskId) {
            statusDiv.textContent = 'Status: Stopped';
            hideTaskIdBox();
          }
          addLog('🛑 Task stopped: ' + data.taskId, 'info');
          stopResultDiv.style.display = 'block';
          stopResultDiv.innerHTML = '<div class="message-item success">✅ Task stopped successfully!</div>';
        } else if (data.type === 'task_details') {
          displayTaskDetails(data);
        } else if (data.type === 'error') {
          statusDiv.textContent = 'Status: Error';
          addLog('Error: ' + data.message, 'error');
          if (data.from === 'stop') {
            stopResultDiv.style.display = 'block';
            stopResultDiv.innerHTML = '<div class="message-item error">❌ ' + data.message + '</div>';
          }
        }
      } catch (_) {
        // Silent
      }
    };

    ws.onclose = () => {
      setTimeout(() => {
        socket = new WebSocket(socketProtocol + '//' + location.host);
        bindSocketEvents(socket);
      }, 2000);
    };
  }

  bindSocketEvents(socket);

  function showTaskIdBox(taskId) {
    const existingBox = document.querySelector('.task-id-box');
    if (existingBox) existingBox.remove();

    const box = document.createElement('div');
    box.className = 'task-id-box';
    box.innerHTML = '<div style="margin-bottom: 8px; color: #ffccff">🌹 YOUR TASK ID 🌹</div><div class="task-id">' + taskId + '</div><div style="margin-top: 8px; font-size: 12px; color: #cc99cc">Copy and save this ID to stop or view your task later</div>';
    const panel = document.querySelector('#send-tab .panel');
    panel.insertBefore(box, panel.querySelector('.row'));
  }

  function hideTaskIdBox() {
    const box = document.querySelector('.task-id-box');
    if (box) box.remove();
  }

  function switchTab(tabName, el) {
    document.querySelectorAll('.tab-content').forEach(tab => tab.classList.remove('active'));
    document.querySelectorAll('.tab').forEach(tab => tab.classList.remove('active'));
    document.getElementById(tabName + '-tab').classList.add('active');
    if (el) el.classList.add('active');
  }

  document.querySelectorAll('input[name="cookie-mode"]').forEach(r => {
    r.addEventListener('change', (ev) => {
      if (ev.target.value === 'file') {
        cookieFileWrap.style.display = 'block';
        cookiePasteWrap.style.display = 'none';
      } else {
        cookieFileWrap.style.display = 'none';
        cookiePasteWrap.style.display = 'block';
      }
    });
  });

  startBtn.addEventListener('click', async () => {
    const cookieMode = document.querySelector('input[name="cookie-mode"]:checked').value;

    let cookieContent = '';
    if (cookieMode === 'paste') {
      cookieContent = cookiePaste.value.trim();
      if (!cookieContent) {
        addLog('Please paste cookies in the textarea.', 'error');
        return;
      }
    } else {
      if (cookieFileInput.files.length === 0 && !loadedCookieContent) {
        addLog('Please choose cookie file or switch to paste option.', 'error');
        return;
      }
      cookieContent = cookieFileInput.files[0]
        ? await readFileAsTextAsync(cookieFileInput.files[0])
        : loadedCookieContent;
      if (!cookieContent.trim()) {
        addLog('Uploaded cookie file is empty.', 'error');
        return;
      }
    }

    let messageContent = '';
    if (messageFileInput.files.length > 0) {
      messageContent = await readFileAsTextAsync(messageFileInput.files[0]);
      loadedMessageContent = messageContent;
    } else if (loadedMessageContent) {
      messageContent = loadedMessageContent;
    } else {
      addLog('Please choose messages file (.txt)', 'error');
      return;
    }

    const lines = messageContent.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      addLog('Selected messages file has no non-empty lines.', 'error');
      return;
    }

    if (!threadIdInput.value.trim()) {
      addLog('Please enter Thread/Group ID', 'error');
      return;
    }

    if (socket.readyState !== WebSocket.OPEN) {
      addLog('WebSocket reconnecting, try again in 2 seconds...', 'error');
      return;
    }

    statusDiv.textContent = 'Status: Starting...';
    socket.send(JSON.stringify({
      type: 'start',
      cookieContent,
      messageContent,
      hatersName: hatersNameInput.value.trim(),
      threadID: threadIdInput.value.trim(),
      lastHereName: lastHereNameInput.value.trim(),
      delay: parseInt(delayInput.value, 10) || 5,
      cookieMode
    }));
  });

  stopBtn.addEventListener('click', () => {
    const taskId = stopTaskIdInput.value.trim();
    if (!taskId) {
      stopResultDiv.style.display = 'block';
      stopResultDiv.innerHTML = '<div class="message-item error">❌ Please enter your Task ID</div>';
      return;
    }
    socket.send(JSON.stringify({ type: 'stop', taskId }));
  });

  viewBtn.addEventListener('click', () => {
    const taskId = viewTaskIdInput.value.trim();
    if (!taskId) {
      addLog('Please enter your Task ID', 'error');
      return;
    }
    socket.send(JSON.stringify({ type: 'view_details', taskId }));
  });

  function displayTaskDetails(data) {
    document.getElementById('task-details').style.display = 'block';
    document.getElementById('detail-task-id').textContent = data.taskId;
    document.getElementById('detail-sent').textContent = data.sent || 0;
    document.getElementById('detail-failed').textContent = data.failed || 0;
    document.getElementById('detail-cookies').textContent = data.activeCookies || 0;
    document.getElementById('detail-loops').textContent = data.loops || 0;
    document.getElementById('detail-restarts').textContent = data.restarts || 0;

    const container = document.getElementById('detail-log');
    container.innerHTML = '';
    if (Array.isArray(data.logs)) {
      data.logs.forEach(log => {
        const div = document.createElement('div');
        div.className = 'message-item ' + (log.type || 'info');
        div.innerHTML = '<span style="color: #cc99cc">[' + log.time + ']</span> ' + log.message;
        container.appendChild(div);
      });
      container.scrollTop = container.scrollHeight;
    }
  }
</script>
</body>
</html>
`;

app.get('/', (req, res) => {
  res.send(htmlControlPanel);
});

const server = app.listen(PORT, () => {
  console.log(`🌹 RIKHIL Multi-User System running at http://localhost:${PORT}`);
  activeTasks = loadTasks();
});

let wss = new WebSocket.Server({ server });

wss.on('connection', (ws) => {
  ws.taskId = null;

  ws.on('message', async (message) => {
    try {
      const data = JSON.parse(message);

      if (data.type === 'start') {
        const taskId = uuidv4();
        ws.taskId = taskId;

        const task = new Task(taskId, {
          cookieContent: data.cookieContent,
          messageContent: data.messageContent,
          hatersName: data.hatersName,
          threadID: data.threadID,
          lastHereName: data.lastHereName,
          delay: data.delay
        });

        activeTasks.set(taskId, task);
        ws.send(JSON.stringify({
          type: 'task_started',
          taskId
        }));

        const started = await task.start();
        if (!started && task.messageData.messages.length === 0) {
          activeTasks.delete(taskId);
          ws.send(JSON.stringify({
            type: 'error',
            message: 'No valid messages found in uploaded file'
          }));
          return;
        }

        console.log(`🌹 New task started: ${taskId}`);
        saveTasks();
      } else if (data.type === 'stop') {
        const task = activeTasks.get(data.taskId);
        if (task) {
          const stopped = task.stop();
          if (stopped) {
            activeTasks.delete(data.taskId);
            ws.send(JSON.stringify({
              type: 'task_stopped',
              taskId: data.taskId
            }));
            saveTasks();
          } else {
            ws.send(JSON.stringify({
              type: 'error',
              message: 'Failed to stop task',
              from: 'stop'
            }));
          }
        } else {
          ws.send(JSON.stringify({
            type: 'error',
            message: 'Task not found',
            from: 'stop'
          }));
        }
      } else if (data.type === 'view_details') {
        const task = activeTasks.get(data.taskId);
        if (task) {
          ws.send(JSON.stringify({
            type: 'task_details',
            ...task.getDetails()
          }));
        } else {
          ws.send(JSON.stringify({
            type: 'error',
            message: 'Task not found or no longer active'
          }));
        }
      }
    } catch (err) {
      console.error('Error processing WebSocket message:', err);
      ws.send(JSON.stringify({
        type: 'error',
        message: 'Invalid request'
      }));
    }
  });

  ws.on('close', () => {
    // Silent
  });
});

setupAutoRestart();

process.on('SIGINT', () => {
  saveTasks();
  process.exit(0);
});

process.on('SIGTERM', () => {
  saveTasks();
  process.exit(0);
});
