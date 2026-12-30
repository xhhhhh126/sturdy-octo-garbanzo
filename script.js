// ================= 番茄钟核心逻辑 =================
const timer = document.getElementById('timer');
const startbtn = document.getElementById('startbtn');
const resetbtn = document.getElementById('resetbtn');
const skipbtn = document.getElementById('skipbtn');
const timerCard = document.getElementById('pomodoro-card');
const phaseBadge = document.getElementById('phase-badge');
const phaseProgressText = document.getElementById('phase-progress-text');
const phaseHint = document.getElementById('phase-hint');
const cycleDots = document.getElementById('cycle-dots');
const dailySummary = document.getElementById('daily-summary');
const autoNextInput = document.getElementById('auto-next');
const soundToggle = document.getElementById('sound-toggle');
const notificationBtn = document.getElementById('notification-btn');
const focusDurationInput = document.getElementById('focus-duration');
const shortBreakDurationInput = document.getElementById('short-break-duration');
const longBreakDurationInput = document.getElementById('long-break-duration');
const modeBtns = document.querySelectorAll('.mode-btn');

const navBtns = document.querySelectorAll('.nav-btn');
const views = document.querySelectorAll('.view');

const TIMER_STORAGE_KEY = 'pomodoro-cycle-v2';
const CYCLE_LENGTH = 4;
const DEFAULT_SETTINGS = Object.freeze({
    focusMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    autoNext: true,
    soundEnabled: true
});
const SETTING_KEYS = {
    focus: 'focusMinutes',
    shortBreak: 'shortBreakMinutes',
    longBreak: 'longBreakMinutes'
};
const DURATION_LIMITS = {
    focus: { min: 1, max: 180 },
    shortBreak: { min: 1, max: 60 },
    longBreak: { min: 1, max: 120 }
};
const MODE_META = {
    focus: {
        label: '专注',
        hint: '保持专注，完成这一轮番茄',
        startLabel: '开始专注',
        continueLabel: '继续专注'
    },
    shortBreak: {
        label: '短休息',
        hint: '离开屏幕，活动一下，给大脑短暂放松',
        startLabel: '开始短休息',
        continueLabel: '继续短休息'
    },
    longBreak: {
        label: '长休息',
        hint: '完成一轮番茄，好好休息，再开始下一轮',
        startLabel: '开始长休息',
        continueLabel: '继续长休息'
    }
};
const MODES = Object.keys(MODE_META);

let timerId = null;
let audioContext = null;
let toastTimerId = null;
let restoredExpiredMessage = '';

let timerState = {
    mode: 'focus',
    remainingMs: DEFAULT_SETTINGS.focusMinutes * 60 * 1000,
    endAt: null,
    running: false,
    cycleFocusCount: 0,
    todayDate: getLocalDateString(),
    todayCompleted: 0,
    settings: { ...DEFAULT_SETTINGS }
};

// 主题切换
const themeDots = document.querySelectorAll('.theme-dot');
themeDots.forEach(dot => {
    dot.addEventListener('click', () => {
        const theme = dot.getAttribute('data-theme');
        if (theme === 'pink') document.body.removeAttribute('data-theme');
        else document.body.setAttribute('data-theme', theme);
        themeDots.forEach(d => {
            d.classList.remove('active');
            d.setAttribute('aria-pressed', 'false');
        });
        dot.classList.add('active');
        dot.setAttribute('aria-pressed', 'true');
    });
});

// 视图切换
navBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        navBtns.forEach(b => b.classList.remove('active'));
        views.forEach(v => v.classList.remove('active'));
        btn.classList.add('active');
        const targetId = btn.getAttribute('data-target');
        document.getElementById(targetId).classList.add('active');
    });
});

function getLocalDateString(date = new Date()) {
    return date.getFullYear() + '-' +
        String(date.getMonth() + 1).padStart(2, '0') + '-' +
        String(date.getDate()).padStart(2, '0');
}

function clampNumber(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function parseDuration(value, fallback, mode) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) return fallback;
    const limits = DURATION_LIMITS[mode] || DURATION_LIMITS.focus;
    return clampNumber(parsed, limits.min, limits.max);
}

function normalizeSettings(rawSettings) {
    const raw = rawSettings && typeof rawSettings === 'object' ? rawSettings : {};
    return {
        focusMinutes: parseDuration(raw.focusMinutes, DEFAULT_SETTINGS.focusMinutes, 'focus'),
        shortBreakMinutes: parseDuration(raw.shortBreakMinutes, DEFAULT_SETTINGS.shortBreakMinutes, 'shortBreak'),
        longBreakMinutes: parseDuration(raw.longBreakMinutes, DEFAULT_SETTINGS.longBreakMinutes, 'longBreak'),
        autoNext: typeof raw.autoNext === 'boolean' ? raw.autoNext : DEFAULT_SETTINGS.autoNext,
        soundEnabled: typeof raw.soundEnabled === 'boolean' ? raw.soundEnabled : DEFAULT_SETTINGS.soundEnabled
    };
}

function getDurationMsForMode(mode, settings = timerState.settings) {
    const settingKey = SETTING_KEYS[mode] || SETTING_KEYS.focus;
    return settings[settingKey] * 60 * 1000;
}

function getCurrentDurationMs() {
    return getDurationMsForMode(timerState.mode);
}

function formatetime(milliseconds) {
    const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
    const totalMinutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;

    if (totalMinutes >= 60) {
        const hours = Math.floor(totalMinutes / 60);
        const minutes = totalMinutes % 60;
        return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }

    return `${String(totalMinutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function createCycleDots() {
    cycleDots.innerHTML = '';
    for (let index = 0; index < CYCLE_LENGTH; index += 1) {
        const dot = document.createElement('span');
        dot.className = 'cycle-dot';
        dot.setAttribute('aria-hidden', 'true');
        cycleDots.appendChild(dot);
    }
}

function ensureCurrentDay() {
    const today = getLocalDateString();
    if (timerState.todayDate === today) return false;
    timerState.todayDate = today;
    timerState.todayCompleted = 0;
    return true;
}

function getRemainingMs() {
    if (timerState.running && timerState.endAt !== null) {
        return Math.max(0, timerState.endAt - Date.now());
    }
    return Math.max(0, timerState.remainingMs);
}

function updateDocumentTitle(timeText = formatetime(getRemainingMs())) {
    const label = MODE_META[timerState.mode].label;
    document.title = timerState.running
        ? `${timeText} · ${label} | 番茄钟`
        : `${label} · 番茄钟`;
}

function renderTimer() {
    const currentRemainingMs = getRemainingMs();
    const timeText = formatetime(currentRemainingMs);
    const meta = MODE_META[timerState.mode];
    const durationMs = getCurrentDurationMs();
    const isPausedMidPhase = !timerState.running && Math.abs(currentRemainingMs - durationMs) > 500;

    timer.textContent = timeText;
    timer.setAttribute('aria-label', `${meta.label}剩余 ${timeText}`);
    startbtn.textContent = timerState.running
        ? '暂停'
        : (isPausedMidPhase ? meta.continueLabel : meta.startLabel);
    updateDocumentTitle(timeText);
}

function updateCycleUI() {
    if (ensureCurrentDay()) {
        persistTimerState();
    }

    const completedCount = clampNumber(timerState.cycleFocusCount, 0, CYCLE_LENGTH);
    const dots = Array.from(cycleDots.children);

    dots.forEach((dot, index) => {
        dot.classList.toggle('completed', index < completedCount);
        dot.classList.toggle(
            'current',
            timerState.mode === 'focus' && index === completedCount && completedCount < CYCLE_LENGTH
        );
    });

    cycleDots.setAttribute(
        'aria-label',
        `本轮已完成 ${completedCount} 个番茄，共 ${CYCLE_LENGTH} 个`
    );

    if (timerState.mode === 'focus') {
        phaseProgressText.textContent = `第 ${Math.min(completedCount + 1, CYCLE_LENGTH)} / ${CYCLE_LENGTH} 个番茄`;
    } else {
        phaseProgressText.textContent = `本轮已完成 ${completedCount} / ${CYCLE_LENGTH} 个番茄`;
    }

    dailySummary.textContent = `今日已完成 ${timerState.todayCompleted} 个番茄`;
}

function renderPhaseUI() {
    const meta = MODE_META[timerState.mode];
    timerCard.dataset.phase = timerState.mode;
    phaseBadge.textContent = meta.label;
    phaseHint.textContent = meta.hint;

    modeBtns.forEach(btn => {
        const isActive = btn.dataset.mode === timerState.mode;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', String(isActive));
    });

    autoNextInput.checked = timerState.settings.autoNext;
    soundToggle.checked = timerState.settings.soundEnabled;
    updateCycleUI();
    renderTimer();
}

function syncSettingsUI() {
    focusDurationInput.value = timerState.settings.focusMinutes;
    shortBreakDurationInput.value = timerState.settings.shortBreakMinutes;
    longBreakDurationInput.value = timerState.settings.longBreakMinutes;
    autoNextInput.checked = timerState.settings.autoNext;
    soundToggle.checked = timerState.settings.soundEnabled;
}

function persistTimerState() {
    const snapshot = {
        version: 2,
        mode: timerState.mode,
        remainingMs: getRemainingMs(),
        endAt: timerState.running ? timerState.endAt : null,
        running: timerState.running,
        cycleFocusCount: timerState.cycleFocusCount,
        todayDate: timerState.todayDate,
        todayCompleted: timerState.todayCompleted,
        settings: { ...timerState.settings }
    };

    try {
        localStorage.setItem(TIMER_STORAGE_KEY, JSON.stringify(snapshot));
    } catch (error) {
        console.warn('番茄钟进度无法写入本地存储：', error);
    }
}

function loadTimerState() {
    let saved = null;
    try {
        const raw = localStorage.getItem(TIMER_STORAGE_KEY);
        if (raw) saved = JSON.parse(raw);
    } catch (error) {
        saved = null;
    }

    if (!saved || typeof saved !== 'object') {
        timerState.todayDate = getLocalDateString();
        return { shouldRun: false };
    }

    const settings = normalizeSettings(saved.settings);
    const mode = MODES.includes(saved.mode) ? saved.mode : 'focus';
    let cycleFocusCount = clampNumber(
        Number.parseInt(saved.cycleFocusCount, 10) || 0,
        0,
        CYCLE_LENGTH
    );

    // 如果用户手动从长休息切回专注，应将下一轮视为新一轮。
    if (mode === 'focus' && cycleFocusCount >= CYCLE_LENGTH) {
        cycleFocusCount = 0;
    }

    let todayDate = typeof saved.todayDate === 'string' ? saved.todayDate : getLocalDateString();
    let todayCompleted = clampNumber(
        Number.parseInt(saved.todayCompleted, 10) || 0,
        0,
        9999
    );

    if (todayDate !== getLocalDateString()) {
        todayDate = getLocalDateString();
        todayCompleted = 0;
    }

    const durationMs = getDurationMsForMode(mode, settings);
    let remainingMs = Number.isFinite(saved.remainingMs)
        ? saved.remainingMs
        : durationMs;
    let endAt = Number.isFinite(saved.endAt) ? saved.endAt : null;
    let running = Boolean(saved.running) && endAt !== null;
    let shouldRun = false;
    let expired = false;

    if (running) {
        const left = endAt - Date.now();
        if (left > 0) {
            remainingMs = Math.min(left, durationMs);
            endAt = Date.now() + remainingMs;
            shouldRun = true;
        } else {
            remainingMs = 0;
            endAt = null;
            running = false;
            expired = true;
        }
    } else {
        remainingMs = clampNumber(remainingMs, 0, durationMs);
        if (remainingMs === 0) remainingMs = durationMs;
    }

    timerState = {
        mode,
        remainingMs,
        endAt,
        running,
        cycleFocusCount,
        todayDate,
        todayCompleted,
        settings
    };

    if (expired) {
        const expiredModeLabel = MODE_META[mode].label;
        advanceAfterPhaseCompletion({ autoStartNext: false, notify: false });
        restoredExpiredMessage = `上次的${expiredModeLabel}已结束，已进入${MODE_META[timerState.mode].label}`;
    }

    return { shouldRun };
}

function startTicker() {
    if (timerId !== null) return;
    timerId = window.setInterval(tick, 250);
}

function stopTicker() {
    if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
    }
}

function tick() {
    if (!timerState.running || timerState.endAt === null) return;

    const left = Math.max(0, timerState.endAt - Date.now());
    timerState.remainingMs = left;

    if (ensureCurrentDay()) {
        updateCycleUI();
        persistTimerState();
    }

    renderTimer();

    if (left <= 0) {
        advanceAfterPhaseCompletion({
            autoStartNext: timerState.settings.autoNext,
            notify: true
        });
    }
}

function canUseAudio() {
    return Boolean(window.AudioContext || window.webkitAudioContext);
}

function primeAudioContext() {
    if (!timerState.settings.soundEnabled || !canUseAudio()) return null;

    if (!audioContext) {
        const AudioCtor = window.AudioContext || window.webkitAudioContext;
        audioContext = new AudioCtor();
    }

    if (audioContext.state === 'suspended') {
        audioContext.resume().catch(() => {});
    }

    return audioContext;
}

function playChime() {
    if (!timerState.settings.soundEnabled) return;

    const context = primeAudioContext();
    if (!context) return;

    const startAt = context.currentTime + 0.03;
    const notes = [523.25, 659.25, 783.99];

    notes.forEach((frequency, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const noteStart = startAt + index * 0.18;

        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(frequency, noteStart);
        gain.gain.setValueAtTime(0.0001, noteStart);
        gain.gain.exponentialRampToValueAtTime(0.14, noteStart + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, noteStart + 0.22);

        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(noteStart);
        oscillator.stop(noteStart + 0.24);
    });
}

function showToast(message, tone = 'info') {
    const toastRegion = document.getElementById('toast-region');
    if (!toastRegion) return;

    window.clearTimeout(toastTimerId);
    const toast = document.createElement('div');
    toast.className = `toast ${tone}`;
    toast.textContent = message;
    toastRegion.replaceChildren(toast);

    window.requestAnimationFrame(() => toast.classList.add('show'));
    toastTimerId = window.setTimeout(() => {
        toast.classList.remove('show');
        window.setTimeout(() => {
            if (toast.isConnected) toast.remove();
        }, 250);
    }, 3600);
}

function updateNotificationButton() {
    if (!('Notification' in window)) {
        notificationBtn.textContent = '浏览器不支持通知';
        notificationBtn.disabled = true;
        return;
    }

    if (Notification.permission === 'granted') {
        notificationBtn.textContent = '桌面通知已开启';
        notificationBtn.disabled = true;
    } else if (Notification.permission === 'denied') {
        notificationBtn.textContent = '桌面通知已被禁用';
        notificationBtn.disabled = true;
    } else {
        notificationBtn.textContent = '开启桌面通知';
        notificationBtn.disabled = false;
    }
}

async function requestNotificationPermission() {
    if (!('Notification' in window)) {
        showToast('当前浏览器不支持桌面通知', 'error');
        return;
    }

    try {
        const permission = await Notification.requestPermission();
        updateNotificationButton();
        if (permission === 'granted') {
            showToast('桌面通知已开启', 'success');
        } else {
            showToast('没有获得桌面通知权限', 'info');
        }
    } catch (error) {
        showToast('无法开启桌面通知，请检查浏览器设置', 'error');
    }
}

function notifyUser(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;

    try {
        const notification = new Notification(title, {
            body,
            tag: 'pomodoro-cycle'
        });
        window.setTimeout(() => notification.close(), 6000);
    } catch (error) {
        // 某些浏览器在页面切换到后台后不允许直接创建通知，此时仍会保留提示音和页面标题提示。
    }
}

function startTimer(primeAudio = true) {
    if (timerState.running) return;

    ensureCurrentDay();
    if (timerState.remainingMs <= 0) {
        timerState.remainingMs = getCurrentDurationMs();
    }

    if (primeAudio) primeAudioContext();

    timerState.endAt = Date.now() + timerState.remainingMs;
    timerState.running = true;
    startTicker();
    renderPhaseUI();
    persistTimerState();
}

function pauseTimer() {
    if (!timerState.running) return;

    const left = Math.max(0, (timerState.endAt || Date.now()) - Date.now());
    if (left <= 0) {
        timerState.remainingMs = 0;
        tick();
        return;
    }

    stopTicker();
    timerState.running = false;
    timerState.endAt = null;
    timerState.remainingMs = left;
    renderPhaseUI();
    persistTimerState();
}

function toggleTimer() {
    if (timerState.running) pauseTimer();
    else startTimer();
}

function advanceAfterPhaseCompletion({ autoStartNext = false, notify = true } = {}) {
    stopTicker();
    timerState.running = false;
    timerState.endAt = null;
    ensureCurrentDay();

    const finishedMode = timerState.mode;
    const finishedLabel = MODE_META[finishedMode].label;
    let message = '';

    if (finishedMode === 'focus') {
        timerState.cycleFocusCount = Math.min(CYCLE_LENGTH, timerState.cycleFocusCount + 1);
        timerState.todayCompleted += 1;

        if (timerState.cycleFocusCount >= CYCLE_LENGTH) {
            timerState.mode = 'longBreak';
            message = `第 ${CYCLE_LENGTH} 个番茄完成，接下来是长休息`;
        } else {
            timerState.mode = 'shortBreak';
            message = `专注完成，本轮已完成 ${timerState.cycleFocusCount} / ${CYCLE_LENGTH} 个番茄，接下来是短休息`;
        }
    } else if (finishedMode === 'longBreak') {
        timerState.cycleFocusCount = 0;
        timerState.mode = 'focus';
        message = '长休息结束，开始新一轮番茄';
    } else {
        timerState.mode = 'focus';
        if (timerState.cycleFocusCount >= CYCLE_LENGTH) {
            timerState.cycleFocusCount = 0;
        }
        message = '短休息结束，继续专注';
    }

    timerState.remainingMs = getCurrentDurationMs();

    if (notify) {
        const nextLabel = MODE_META[timerState.mode].label;
        const nextMinutes = Math.round(getCurrentDurationMs() / 60000);
        playChime();
        notifyUser(`${finishedLabel}结束`, `${message}。下一阶段：${nextLabel}（${nextMinutes} 分钟）`);
        showToast(message, 'success');
    }

    if (autoStartNext) {
        startTimer(false);
    } else {
        renderPhaseUI();
        persistTimerState();
    }
}

function resetCurrentPhase() {
    stopTicker();
    timerState.running = false;
    timerState.endAt = null;
    timerState.remainingMs = getCurrentDurationMs();
    renderPhaseUI();
    persistTimerState();
    showToast(`已重置${MODE_META[timerState.mode].label}`, 'info');
}

function skipCurrentPhase() {
    const wasRunning = timerState.running;
    const skippedMode = timerState.mode;
    stopTicker();
    timerState.running = false;
    timerState.endAt = null;

    if (skippedMode === 'focus') {
        timerState.mode = 'shortBreak';
        showToast('已跳过本次专注（不会计入番茄数），进入短休息', 'info');
    } else if (skippedMode === 'longBreak') {
        timerState.cycleFocusCount = 0;
        timerState.mode = 'focus';
        showToast('已跳过长休息，开始新一轮番茄', 'info');
    } else {
        timerState.mode = 'focus';
        showToast('已跳过短休息，继续专注', 'info');
    }

    if (timerState.mode === 'focus' && timerState.cycleFocusCount >= CYCLE_LENGTH) {
        timerState.cycleFocusCount = 0;
    }

    timerState.remainingMs = getCurrentDurationMs();

    if (wasRunning && timerState.settings.autoNext) {
        startTimer();
    } else {
        renderPhaseUI();
        persistTimerState();
    }
}

function selectMode(mode) {
    if (!MODE_META[mode] || mode === timerState.mode) return;

    stopTicker();
    timerState.running = false;
    timerState.endAt = null;
    timerState.mode = mode;

    if (mode === 'focus' && timerState.cycleFocusCount >= CYCLE_LENGTH) {
        timerState.cycleFocusCount = 0;
    }

    timerState.remainingMs = getCurrentDurationMs();
    renderPhaseUI();
    persistTimerState();
    showToast(`已切换到${MODE_META[mode].label}`, 'info');
}

function handleDurationChange(mode, input) {
    const settingKey = SETTING_KEYS[mode];
    const oldDurationMs = getCurrentDurationMs();
    const wasFreshCurrentPhase = timerState.mode === mode &&
        !timerState.running &&
        Math.abs(timerState.remainingMs - oldDurationMs) < 1000;

    const nextMinutes = parseDuration(
        input.value,
        timerState.settings[settingKey],
        mode
    );

    input.value = nextMinutes;
    timerState.settings[settingKey] = nextMinutes;

    if (timerState.mode === mode && wasFreshCurrentPhase) {
        timerState.remainingMs = getDurationMsForMode(mode);
    }

    renderPhaseUI();
    persistTimerState();

    if (timerState.mode === mode && wasFreshCurrentPhase) {
        showToast(`${MODE_META[mode].label}已更新为 ${nextMinutes} 分钟`, 'success');
    } else {
        showToast('时长已保存，将在下一阶段或重置后生效', 'info');
    }
}

startbtn.addEventListener('click', toggleTimer);
resetbtn.addEventListener('click', resetCurrentPhase);
skipbtn.addEventListener('click', skipCurrentPhase);

modeBtns.forEach(btn => {
    btn.addEventListener('click', () => selectMode(btn.dataset.mode));
});

focusDurationInput.addEventListener('change', () => handleDurationChange('focus', focusDurationInput));
shortBreakDurationInput.addEventListener('change', () => handleDurationChange('shortBreak', shortBreakDurationInput));
longBreakDurationInput.addEventListener('change', () => handleDurationChange('longBreak', longBreakDurationInput));

autoNextInput.addEventListener('change', () => {
    timerState.settings.autoNext = autoNextInput.checked;
    persistTimerState();
    showToast(autoNextInput.checked ? '已开启自动开始下一阶段' : '已关闭自动开始下一阶段', 'info');
});

soundToggle.addEventListener('change', () => {
    timerState.settings.soundEnabled = soundToggle.checked;
    if (soundToggle.checked) primeAudioContext();
    persistTimerState();
    showToast(soundToggle.checked ? '已开启结束提示音' : '已关闭结束提示音', 'info');
});

notificationBtn.addEventListener('click', requestNotificationPermission);

document.addEventListener('visibilitychange', () => {
    if (!document.hidden && timerState.running) tick();
});

window.addEventListener('focus', () => {
    if (timerState.running) tick();
});

window.addEventListener('pagehide', persistTimerState);
window.addEventListener('beforeunload', persistTimerState);

function initTimer() {
    createCycleDots();
    const { shouldRun } = loadTimerState();
    syncSettingsUI();
    renderPhaseUI();
    updateNotificationButton();
    persistTimerState();

    if (shouldRun) startTicker();

    if (restoredExpiredMessage) {
        showToast(restoredExpiredMessage, 'info');
        restoredExpiredMessage = '';
    }
}

initTimer();

// ================= 任务管理逻辑 =================
const addBtn = document.getElementById('add-task');
const modal = document.getElementById('task-modal');
const cancelBtn = document.getElementById('cancel-task');
const confirmBtn = document.getElementById('confirm-task');
const modalInput = document.getElementById('modal-task-input');
const taskList = document.getElementById('task-list');
const clearBtn = document.getElementById('clear-tasks');
const modalDeadline = document.getElementById('modal-task-deadline');

let tasks = [];

function saveTasks() {
    localStorage.setItem('my-tasks', JSON.stringify(tasks));
}

function loadTasks() {
    try {
        const savedTasks = localStorage.getItem('my-tasks');
        if (savedTasks) tasks = JSON.parse(savedTasks);
        if (!Array.isArray(tasks)) tasks = [];
    } catch (e) {
        tasks = [];
    }
}

function getDeadlineText(deadlineStr) {
    if (!deadlineStr) return '';
    const now = new Date();
    const deadline = new Date(deadlineStr);
    const diffMs = deadline - now;
    if (diffMs < 0) return '⚠️ 已过期';
    
    const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const mins = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
    
    if (days > 0) return `🕒 还剩 ${days} 天 ${hours} 小时`;
    if (hours > 0) return `🕒 还剩 ${hours} 小时 ${mins} 分钟`;
    return `🕒 还剩 ${mins} 分钟`;
}

function renderTasks() {
    taskList.innerHTML = '';
    tasks.forEach((task, index) => {
        const card = document.createElement('div');
        card.className = 'task-card';
        const infoDiv = document.createElement('div');
        infoDiv.className = 'task-info';

        const textEl = document.createElement('span');
        textEl.className = 'task-text';
        textEl.textContent = task.text || '未命名任务';
        infoDiv.appendChild(textEl);

        if (task.deadline) {
            const deadlineEl = document.createElement('span');
            deadlineEl.className = 'task-deadline';
            const deadlineText = getDeadlineText(task.deadline);
            deadlineEl.textContent = deadlineText;
            if (deadlineText.includes('已过期')) deadlineEl.classList.add('overdue');
            infoDiv.appendChild(deadlineEl);
        }

        const delBtn = document.createElement('button');
        delBtn.className = 'delete-task-btn';
        delBtn.textContent = '✖';
        delBtn.addEventListener('click', () => {
            tasks.splice(index, 1);
            saveTasks();
            renderTasks();
        });

        card.appendChild(infoDiv);
        card.appendChild(delBtn);
        taskList.appendChild(card);
    });
}

// 弹窗交互
addBtn.addEventListener('click', () => {
    modal.classList.add('show');
    modalInput.value = '';
    modalDeadline.value = '';
    modalInput.focus();
});

cancelBtn.addEventListener('click', () => modal.classList.remove('show'));

modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.remove('show');
});

confirmBtn.addEventListener('click', () => {
    const text = modalInput.value.trim();
    const deadline = modalDeadline.value;

    if (text === '') {
        alert('任务内容不能为空哦！');
        return;
    }

    tasks.unshift({ text: text, deadline: deadline });
    saveTasks();
    renderTasks();
    modal.classList.remove('show');
});

modalInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') confirmBtn.click();
});

clearBtn.addEventListener('click', () => {
    if (tasks.length === 0) return;
    if (confirm('确定要清空所有任务吗？')) {
        tasks = [];
        saveTasks();
        renderTasks();
    }
});

loadTasks();
renderTasks();
setInterval(renderTasks, 60000);

console.log("✅ 所有 JS 代码加载成功，按钮已绑定！");


const addCheckinBtn = document.getElementById('add-checkin');
const checkinModal = document.getElementById('checkin-modal');
const cancelCheckinBtn = document.getElementById('cancel-checkin');
const confirmCheckinBtn = document.getElementById('confirm-checkin');
const modalCheckinInput = document.getElementById('modal-checkin-input');
const checkinList = document.getElementById('checkin-list');
const clearCheckinsBtn = document.getElementById('clear-checkins');

let checkins = [];

function getTodayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function loadCheckins() {
    const savedDate = localStorage.getItem('my-checkins-date');
    const today = getTodayStr();

    if (savedDate !== today) {
        localStorage.removeItem('my-checkins');
        localStorage.setItem('my-checkins-date', today);
        checkins = [];
        return;
    }

    const saved = localStorage.getItem('my-checkins');
    if (saved) {
        try {
            checkins = JSON.parse(saved);
        } catch (e) {
            checkins = [];
        }
    }
}

function saveCheckins() {
    localStorage.setItem('my-checkins', JSON.stringify(checkins));
    localStorage.setItem('my-checkins-date', getTodayStr());
}

function renderCheckins() {
    checkinList.innerHTML = '';
    checkins.forEach((item, index) => {
        const card = document.createElement('div');
        card.className = 'checkin-card' + (item.done ? ' completed' : '');

        // 复选框
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'checkin-checkbox';
        checkbox.checked = item.done;

        // 文字
        const textEl = document.createElement('span');
        textEl.className = 'checkin-text';
        textEl.textContent = item.text;

        // 删除按钮
        const delBtn = document.createElement('button');
        delBtn.className = 'delete-task-btn';
        delBtn.textContent = '✖';
        delBtn.addEventListener('click', () => {
            checkins.splice(index, 1);
            saveCheckins();
            renderCheckins();
        });

        // 勾选事件
        checkbox.addEventListener('change', () => {
            checkins[index].done = checkbox.checked;
            card.classList.toggle('completed', checkbox.checked);
            saveCheckins();
        });

        card.appendChild(checkbox);
        card.appendChild(textEl);
        card.appendChild(delBtn);
        checkinList.appendChild(card);
    });
}

addCheckinBtn.addEventListener('click', () => {
    checkinModal.classList.add('show');
    modalCheckinInput.value = '';
    modalCheckinInput.focus();
});

cancelCheckinBtn.addEventListener('click', () => checkinModal.classList.remove('show'));

checkinModal.addEventListener('click', (e) => {
    if (e.target === checkinModal) checkinModal.classList.remove('show');
});

confirmCheckinBtn.addEventListener('click', () => {
    const text = modalCheckinInput.value.trim();
    if (text === '') {
        alert('打卡内容不能为空哦！');
        return;
    }
    checkins.unshift({ text: text, done: false });
    saveCheckins();
    renderCheckins();
    checkinModal.classList.remove('show');
});

modalCheckinInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') confirmCheckinBtn.click();
});

clearCheckinsBtn.addEventListener('click', () => {
    if (checkins.length === 0) return;
    if (confirm('确定要清空今日打卡项吗？')) {
        checkins = [];
        saveCheckins();
        renderCheckins();
    }
});

loadCheckins();
renderCheckins();