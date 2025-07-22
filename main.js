// Wait for jsnes to be loaded from the script tag
if (typeof jsnes === 'undefined') {
    throw new Error('jsnes not loaded!');
}
const NES = jsnes.NES;

const SCREEN_WIDTH = 256;
const SCREEN_HEIGHT = 240;
const FRAMEBUFFER_SIZE = SCREEN_WIDTH * SCREEN_HEIGHT;

const canvas = document.getElementById('screen');
const canvasContext = canvas.getContext('2d', { willReadFrequently: true });
const romFile = document.getElementById('rom-file');
const romLoader = document.getElementById('rom-loader');
const statusDiv = document.getElementById('status');
const aiModeToggle = document.getElementById('ai-mode-toggle');
const aiStatusContainer = document.getElementById('ai-status');
const aiOutput = document.getElementById('ai-output');
const aiHistoryLog = document.getElementById('ai-history-log');
const aiManifest = document.getElementById('ai-manifest');
const aiSpeedSlider = document.getElementById('ai-speed-slider');
const aiSpeedValue = document.getElementById('ai-speed-value');

let imageData = canvasContext.getImageData(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);
let framebuffer_u8 = new Uint8ClampedArray(imageData.data.buffer);
let framebuffer_u32 = new Uint32Array(imageData.data.buffer);

let nes = null;
let animationFrameId = null;

// --- AI Player ---
let isAiModeActive = false;
let aiIsThinking = false;
let aiConversationHistory = [];
let aiThinkingInterval = 1000;

const AI_BUTTON_MAP = {
    'UP': jsnes.Controller.BUTTON_UP,
    'DOWN': jsnes.Controller.BUTTON_DOWN,
    'LEFT': jsnes.Controller.BUTTON_LEFT,
    'RIGHT': jsnes.Controller.BUTTON_RIGHT,
    'A': jsnes.Controller.BUTTON_A,
    'B': jsnes.Controller.BUTTON_B,
    'START': jsnes.Controller.BUTTON_START,
    'SELECT': jsnes.Controller.BUTTON_SELECT
};

const MAX_HISTORY_ITEMS = 10;

function addHistoryEntry(imageUrl, observation, thought, actions, progress) {
    const historyItem = document.createElement('div');
    historyItem.className = 'history-item';

    const img = document.createElement('img');
    img.src = imageUrl;
    historyItem.appendChild(img);

    const observationHeader = document.createElement('h4');
    observationHeader.textContent = `Observation (Progress: ${progress}/10)`;
    historyItem.appendChild(observationHeader);

    const observationText = document.createElement('p');
    observationText.textContent = observation;
    historyItem.appendChild(observationText);

    const thoughtHeader = document.createElement('h4');
    thoughtHeader.textContent = 'Thought';
    historyItem.appendChild(thoughtHeader);

    const thoughtText = document.createElement('p');
    thoughtText.textContent = thought;
    historyItem.appendChild(thoughtText);

    const actionsHeader = document.createElement('h4');
    actionsHeader.textContent = 'Actions Taken';
    historyItem.appendChild(actionsHeader);
    
    const actionsText = document.createElement('p');
    const actionsString = actions.map(a => `${a.keys.join(' + ')} for ${a.duration}ms`).join(', ');
    actionsText.textContent = actionsString || "No action taken.";
    historyItem.appendChild(actionsText);

    aiHistoryLog.prepend(historyItem);

    // Limit the number of history items
    while (aiHistoryLog.children.length > MAX_HISTORY_ITEMS) {
        aiHistoryLog.removeChild(aiHistoryLog.lastChild);
    }
}

function updateAiStatus(text, isJson = false) {
    if (isJson) {
        try {
            const jsonObj = JSON.parse(text);
            aiOutput.textContent = JSON.stringify(jsonObj, null, 2);
        } catch (e) {
            aiOutput.textContent = text;
        }
    } else {
        aiOutput.textContent = text;
    }
}

async function executeAiActions(actions) {
    if (!actions || !Array.isArray(actions)) return;

    for (const actionGroup of actions) {
        if (!actionGroup.keys || !Array.isArray(actionGroup.keys) || !actionGroup.duration) continue;

        const buttons = actionGroup.keys.map(key => AI_BUTTON_MAP[key]).filter(b => typeof b !== 'undefined');
        if (buttons.length === 0) continue;
        
        const keyStr = actionGroup.keys.join(' + ');
        updateAiStatus(`Executing: Press ${keyStr} for ${actionGroup.duration}ms. Thought: ${actionGroup.thought || ''}`);

        // Press all buttons down
        for (const button of buttons) {
            nes.buttonDown(1, button);
        }

        // Wait for duration
        await new Promise(resolve => setTimeout(resolve, actionGroup.duration));

        // Release all buttons
        for (const button of buttons) {
            nes.buttonUp(1, button);
        }
        
        // Give a small pause between action groups
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}

async function aiPerceptionAndAction() {
    if (!isAiModeActive || aiIsThinking || !nes) return;

    aiIsThinking = true;
    updateAiStatus('AI is observing...');

    const imageDataUrl = canvas.toDataURL('image/jpeg');
    const manifestText = aiManifest.value;

    const systemPrompt = `You are an expert NES player AI. Your goal is to analyze game frames and decide on actions to progress.

**Analysis & Action Workflow:**
1.  **Observe:** Describe the current game frame. Identify the game state (title screen, menu, gameplay, etc.).
2.  **Think:** Formulate a plan. Reference your action history. Did previous actions lead to progress? If you are stuck, change your strategy. Don't repeat actions with low progress scores.
3.  **Act:** Define a sequence of actions. You can press multiple buttons at once for complex moves.
4.  **Evaluate:** After analyzing the new frame, assign a 'progress' score (1-10) to your *previous* action. 1 means no progress or got stuck; 10 means significant progress (e.g., passed a level, beat a boss). This score is crucial for learning.

**Action Format:**
Your actions must be an array of objects. Each object can contain multiple keys to be pressed simultaneously.
-   `keys`: An array of strings (e.g., ["RIGHT", "A"] for a running jump).
-   `duration`: How long to hold the keys (in milliseconds). 100ms is a quick tap, 500ms is a hold.
-   `thought`: A brief justification for this specific action.

The available keys are: ${Object.keys(AI_BUTTON_MAP).join(', ')}.
${manifestText ? `The user has provided the following manifest/information to help you:\n${manifestText}` : ''}

Respond ONLY with a JSON object following this schema, with no other text:
{
  "observation": "A brief description of what is happening in the frame and the current game state.",
  "thought": "Your overall reasoning for the next set of actions, considering past progress.",
  "progress": "number (1-10) - How much progress did your LAST set of actions make? Be critical. If it's the first frame, set this to 5.",
  "actions": [
    { "keys": ["string"], "duration": "number", "thought": "string" }
  ]
}`;

    const userMessage = {
        role: "user",
        content: [{
            type: "text",
            text: `Here is the current game frame. Your last actions and observations are in the history. What's your next move? Remember to evaluate the progress of your last move.`
        }, {
            type: "image_url",
            image_url: {
                url: imageDataUrl
            },
        }, ],
    };

    // Keep history from getting too large
    aiConversationHistory = aiConversationHistory.slice(-6); // 3 pairs of user/assistant messages
    
    try {
        updateAiStatus('AI is thinking...');
        const completion = await websim.chat.completions.create({
            messages: [{
                role: "system",
                content: systemPrompt
            }, ...aiConversationHistory, userMessage],
            json: true,
        });

        const responseText = completion.content;
        updateAiStatus(responseText, true);
        const result = JSON.parse(responseText);
        
        // Add to history log on the right panel
        addHistoryEntry(imageDataUrl, result.observation, result.thought, result.actions, result.progress);

        // Add new messages to history for context
        aiConversationHistory.push(userMessage);
        aiConversationHistory.push(completion);

        await executeAiActions(result.actions);

    } catch (error) {
        console.error("AI Error:", error);
        updateAiStatus(`An error occurred: ${error.message}`);
    } finally {
        aiIsThinking = false;
        // Schedule next AI action after a delay
        if (isAiModeActive) {
            setTimeout(aiPerceptionAndAction, aiThinkingInterval);
        }
    }
}

aiModeToggle.addEventListener('change', (e) => {
    isAiModeActive = e.target.checked;
    aiStatusContainer.style.display = isAiModeActive ? 'block' : 'none';
    if (isAiModeActive) {
        if (!nes) {
            updateAiStatus("Please load a ROM before activating AI mode.");
            e.target.checked = false;
            isAiModeActive = false;
            aiStatusContainer.style.display = 'none';
            return;
        }
        updateAiStatus('AI Mode Activated. Starting perception loop...');
        aiConversationHistory = []; // Reset history
        aiHistoryLog.innerHTML = ''; // Clear history panel
        aiPerceptionAndAction();
    } else {
        updateAiStatus('AI Mode Deactivated.');
    }
});

aiSpeedSlider.addEventListener('input', (e) => {
    aiThinkingInterval = parseInt(e.target.value, 10);
    aiSpeedValue.textContent = `${aiThinkingInterval} ms`;
});

// --- Timing ---
const NTSC_FRAMERATE = 60.0988;
const FRAME_TIME = 1000 / NTSC_FRAMERATE;
let lastFrameTime = 0;
let accumulator = 0;

// --- Audio ---
const AUDIO_BUFFERING = 512;
const SAMPLE_COUNT = 4 * 1024;
const SAMPLE_MASK = SAMPLE_COUNT - 1;
const audio_samples_L = new Float32Array(SAMPLE_COUNT);
const audio_samples_R = new Float32Array(SAMPLE_COUNT);
let audio_write_cursor = 0;
let audio_read_cursor = 0;
let audioContext = null;

function audio_remain() {
    return (audio_write_cursor - audio_read_cursor) & SAMPLE_MASK;
}

function audio_callback(event) {
    if (!nes) return;

    const dst_l = event.outputBuffer.getChannelData(0);
    const dst_r = event.outputBuffer.getChannelData(1);
    const len = dst_l.length;

    const remain = audio_remain();
    const samples_to_process = Math.min(len, remain);

    for (let i = 0; i < samples_to_process; i++) {
        dst_l[i] = audio_samples_L[audio_read_cursor];
        dst_r[i] = audio_samples_R[audio_read_cursor];
        audio_read_cursor = (audio_read_cursor + 1) & SAMPLE_MASK;
    }
     for (let i = samples_to_process; i < len; i++) {
        dst_l[i] = 0;
        dst_r[i] = 0;
    }
}

function onAudioSample(l, r) {
    audio_samples_L[audio_write_cursor] = l;
    audio_samples_R[audio_write_cursor] = r;
    audio_write_cursor = (audio_write_cursor + 1) & SAMPLE_MASK;
}

// --- Main Loop ---

function onFrame(frameBuffer) {
    for (let i = 0; i < FRAMEBUFFER_SIZE; i++) {
        framebuffer_u32[i] = 0xFF000000 | frameBuffer[i];
    }
    canvasContext.putImageData(imageData, 0, 0);
}

function main_loop(timestamp) {
    if (!nes) {
        return;
    }

    if (lastFrameTime === 0) {
        lastFrameTime = timestamp;
    }

    accumulator += timestamp - lastFrameTime;
    lastFrameTime = timestamp;

    while (accumulator >= FRAME_TIME) {
        nes.frame();
        accumulator -= FRAME_TIME;
    }

    animationFrameId = requestAnimationFrame(main_loop);
}

function startEmulator(romData) {
    if (animationFrameId) {
        cancelAnimationFrame(animationFrameId);
    }
    if (audioContext) {
        audioContext.close();
    }

    statusDiv.textContent = 'Emulator running.';
    romLoader.classList.add('hidden');

    audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const scriptNode = audioContext.createScriptProcessor(AUDIO_BUFFERING, 0, 2);
    scriptNode.onaudioprocess = audio_callback;
    scriptNode.connect(audioContext.destination);

    nes = new NES({
        onFrame: onFrame,
        onAudioSample: onAudioSample,
        sampleRate: audioContext.sampleRate,
    });

    nes.loadROM(romData);
    
    lastFrameTime = 0;
    accumulator = 0;
    animationFrameId = requestAnimationFrame(main_loop);
}


// --- Controls ---
const KEYMAP = {
    87: {p: 1, b: jsnes.Controller.BUTTON_UP},     // W
    83: {p: 1, b: jsnes.Controller.BUTTON_DOWN},   // S
    65: {p: 1, b: jsnes.Controller.BUTTON_LEFT},   // A
    68: {p: 1, b: jsnes.Controller.BUTTON_RIGHT},  // D
    38: {p: 1, b: jsnes.Controller.BUTTON_UP},     // Up
    40: {p: 1, b: jsnes.Controller.BUTTON_DOWN},   // Down
    37: {p: 1, b: jsnes.Controller.BUTTON_LEFT},   // Left
    39: {p: 1, b: jsnes.Controller.BUTTON_RIGHT},  // Right
    75: {p: 1, b: jsnes.Controller.BUTTON_A},      // K
    74: {p: 1, b: jsnes.Controller.BUTTON_B},      // J
    13: {p: 1, b: jsnes.Controller.BUTTON_START},  // Enter
    16: {p: 1, b: jsnes.Controller.BUTTON_SELECT}, // Shift
};

function handleKey(e, isDown) {
    if (KEYMAP.hasOwnProperty(e.keyCode)) {
        const {p, b} = KEYMAP[e.keyCode];
        if (nes) {
            if (isDown) {
                nes.buttonDown(p, b);
            } else {
                nes.buttonUp(p, b);
            }
        }
        e.preventDefault();
    }
}

document.addEventListener('keydown', (e) => {
    if (!isAiModeActive) handleKey(e, true);
});
document.addEventListener('keyup', (e) => {
     if (!isAiModeActive) handleKey(e, false);
});


// --- ROM Loading ---
romFile.addEventListener('change', (event) => {
    const file = event.target.files[0];
    if (!file) {
        return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
        startEmulator(e.target.result);
    };
    reader.onerror = (e) => {
        statusDiv.textContent = 'Error reading ROM file.';
        console.error('File reading error', e);
    };
    reader.readAsBinaryString(file);
});