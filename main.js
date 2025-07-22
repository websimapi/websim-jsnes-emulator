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

function addHistoryEntry(imageUrl, observation, thought) {
    const historyItem = document.createElement('div');
    historyItem.className = 'history-item';

    const img = document.createElement('img');
    img.src = imageUrl;
    historyItem.appendChild(img);

    const observationHeader = document.createElement('h4');
    observationHeader.textContent = 'Observation';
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

    for (const action of actions) {
        const button = AI_BUTTON_MAP[action.key];
        if (typeof button !== 'undefined') {
            updateAiStatus(`Executing: Press ${action.key} for ${action.duration}ms. Thought: ${action.thought || ''}`);
            nes.buttonDown(1, button);
            await new Promise(resolve => setTimeout(resolve, action.duration));
            nes.buttonUp(1, button);
        }
        // Give a small pause between actions
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}

async function aiPerceptionAndAction() {
    if (!isAiModeActive || aiIsThinking || !nes) return;

    aiIsThinking = true;
    updateAiStatus('AI is observing...');

    const imageDataUrl = canvas.toDataURL('image/jpeg');
    const manifestText = aiManifest.value;

    const systemPrompt = `You are an expert NES player AI. Your goal is to understand the game from a single frame and decide on the best sequence of actions to take to progress and "beat" the game.
Analyze the provided image from the game. Based on the image and your memory of past actions, describe what you see, formulate a thought process, and then define a sequence of actions.

**Advanced Gaming Strategy:**
- **Game State Recognition:** First, identify the current game state. Is it a title screen, a menu, a map, gameplay, a cutscene, or a "Game Over" screen? Your actions should be tailored to the state.
- **Menu/Map Navigation:** If you detect a menu, map, or selection screen, your primary goal is to navigate it to start or resume gameplay. Use UP, DOWN, LEFT, RIGHT to navigate, and START or A to confirm a selection. If one doesn't work, try the other.
- **Getting Unstuck:** If you find yourself in the same situation for several frames (e.g., stuck on a screen, not moving), you might be in a menu or paused. Try pressing START or SELECT to exit. Sometimes, a combination of actions is needed.
- **Complex Actions:** Don't just press single buttons. Some situations require combos, like holding RIGHT while pressing A to run and jump. Your 'actions' array can include multiple button presses. However, keep actions short and targeted.
- **Learning from History:** Review your conversation history. If your previous actions didn't lead to progress, analyze why and change your strategy. Don't repeat failing actions.

The available keys are: ${Object.keys(AI_BUTTON_MAP).join(', ')}.
${manifestText ? `The user has provided the following manifest/information to help you:\n${manifestText}` : ''}

Respond ONLY with a JSON object following this schema, with no other text:
{
  "observation": "A brief description of what is happening in the frame, including the likely game state (e.g., 'Title Screen', 'In-game Level', 'Map Screen').",
  "thought": "Your reasoning for the next actions. Justify why you've chosen these actions based on the observation, game state, and your goal to progress.",
  "actions": [
    { "key": "string (e.g., 'RIGHT', 'A')", "duration": "number (in milliseconds, e.g., 100 for a quick tap, 500 for a hold)" }
  ]
}`;

    const userMessage = {
        role: "user",
        content: [{
            type: "text",
            text: `Here is the current game frame. Your last actions and observations are in the history. What's your next move?`
        }, {
            type: "image_url",
            image_url: {
                url: imageDataUrl
            },
        }, ],
    };

    // Keep history from getting too large
    aiConversationHistory = aiConversationHistory.slice(-4); 
    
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
        addHistoryEntry(imageDataUrl, result.observation, result.thought);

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