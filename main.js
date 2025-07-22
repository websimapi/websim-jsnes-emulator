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
const toast = document.getElementById('toast');
const thinkingIndicator = document.getElementById('thinking-indicator');
const historyPlaceholder = document.getElementById('history-placeholder');

let imageData = canvasContext.getImageData(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);
let framebuffer_u8 = new Uint8ClampedArray(imageData.data.buffer);
let framebuffer_u32 = new Uint32Array(imageData.data.buffer);

let nes = null;
let animationFrameId = null;

function showToast(message, duration = 3000) {
    toast.textContent = message;
    toast.classList.remove('hidden');
    setTimeout(() => {
        toast.classList.add('hidden');
    }, duration);
}

// --- AI Player ---
let isAiModeActive = false;
let aiIsThinking = false;
let aiConversationHistory = [];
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

function addHistoryEntry(imageUrl, observation, thought, actions) {
    if (historyPlaceholder) {
        historyPlaceholder.style.display = 'none';
    }

    const historyItem = document.createElement('div');
    historyItem.className = 'history-item';

    const img = document.createElement('img');
    img.src = imageUrl;
    historyItem.appendChild(img);

    const observationHeader = document.createElement('h4');
    observationHeader.innerHTML = '&#128064; Observation';
    historyItem.appendChild(observationHeader);

    const observationText = document.createElement('p');
    observationText.textContent = observation;
    historyItem.appendChild(observationText);

    const thoughtHeader = document.createElement('h4');
    thoughtHeader.innerHTML = '&#129504; Thought';
    historyItem.appendChild(thoughtHeader);

    const thoughtText = document.createElement('p');
    thoughtText.textContent = thought;
    historyItem.appendChild(thoughtText);

    const actionsHeader = document.createElement('h4');
    actionsHeader.innerHTML = '&#127918; Actions';
    historyItem.appendChild(actionsHeader);

    const actionsList = document.createElement('ul');
    actions.forEach(action => {
        const li = document.createElement('li');
        li.textContent = `Press ${action.key} for ${action.duration}ms`;
        actionsList.appendChild(li);
    });
    historyItem.appendChild(actionsList);

    aiHistoryLog.prepend(historyItem);

    // Limit the number of history items
    while (aiHistoryLog.children.length > MAX_HISTORY_ITEMS + 1) { // +1 for placeholder
        aiHistoryLog.removeChild(aiHistoryLog.lastChild);
    }
}

function updateAiStatus(text, isJson = false, isThinking = false) {
    if (isThinking) {
        thinkingIndicator.classList.remove('hidden');
    } else {
        thinkingIndicator.classList.add('hidden');
    }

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
        const duration = Number(action.duration) || 100;

        if (typeof button !== 'undefined') {
            updateAiStatus(`Executing: Press ${action.key} for ${duration}ms. Thought: ${action.thought || ''}`);
            nes.buttonDown(1, button);
            await new Promise(resolve => setTimeout(resolve, duration));
            nes.buttonUp(1, button);
        }
        // Give a small pause between actions
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}

async function aiPerceptionAndAction() {
    if (!isAiModeActive || aiIsThinking || !nes) return;

    aiIsThinking = true;
    updateAiStatus('AI is observing...', false, true);

    const imageDataUrl = canvas.toDataURL('image/jpeg');
    const manifestText = aiManifest.value;

    const systemPrompt = `You are an expert NES player AI. Your goal is to understand the game from a single frame and decide on the best sequence of actions to take to progress and "beat" the game.
Analyze the provided image from the game.
Based on the image and your memory of past actions, describe what you see, formulate a thought process, and then define a sequence of actions to take.
The available keys are: ${Object.keys(AI_BUTTON_MAP).join(', ')}.
${manifestText ? `The user has provided the following manifest/information to help you:\n${manifestText}` : ''}
Respond ONLY with a JSON object following this schema, with no other text:
{
  "observation": "A brief description of what is happening in the frame.",
  "thought": "Your reasoning for the next actions based on the observation and past context. Be concise but clear.",
  "actions": [
    { "key": "string (e.g., 'RIGHT', 'A')", "duration": "number (in milliseconds, keep it short, like 50-500ms)" }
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
        updateAiStatus('AI is thinking...', false, true);
        const completion = await websim.chat.completions.create({
            messages: [{
                role: "system",
                content: systemPrompt
            }, ...aiConversationHistory, userMessage],
            json: true,
        });
        updateAiStatus('AI has decided.', false, false);
        const responseText = completion.content;
        
        const result = JSON.parse(responseText);
        updateAiStatus(JSON.stringify(result.actions, null, 2), false, false);
        
        // Add to history log on the right panel
        addHistoryEntry(imageDataUrl, result.observation, result.thought, result.actions || []);

        // Add new messages to history for context
        aiConversationHistory.push(userMessage);
        aiConversationHistory.push(completion);

        await executeAiActions(result.actions);

    } catch (error) {
        console.error("AI Error:", error);
        updateAiStatus(`An error occurred: ${error.message}`, false, false);
        showToast(`AI Error: ${error.message}`);
    } finally {
        aiIsThinking = false;
        // Schedule next AI action after a delay
        if (isAiModeActive) {
            setTimeout(aiPerceptionAndAction, 1000); // Wait 1 second before next AI cycle
        }
    }
}

aiModeToggle.addEventListener('change', (e) => {
    isAiModeActive = e.target.checked;
    
    if (isAiModeActive) {
        if (!nes) {
            updateAiStatus("Please load a ROM before activating AI mode.");
            showToast("Load a ROM before enabling AI Mode.");
            e.target.checked = false;
            isAiModeActive = false;
            return;
        }
        showToast("AI Mode Activated!", 2000);
        updateAiStatus('AI Mode Activated. Starting perception loop...');
        aiConversationHistory = []; // Reset history
        aiHistoryLog.innerHTML = ''; // Clear history panel
        aiHistoryLog.appendChild(historyPlaceholder);
        historyPlaceholder.style.display = 'block';

        aiPerceptionAndAction();
    } else {
        showToast("AI Mode Deactivated.", 2000);
        updateAiStatus('AI Mode Deactivated.', false, false);
    }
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
    
    if (isAiModeActive) {
       showToast("ROM loaded. AI is restarting.", 2000);
       aiModeToggle.checked = true; // Make sure it stays checked
       aiPerceptionAndAction();
    }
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
        try {
            startEmulator(e.target.result);
        } catch (err) {
            showToast(`Error loading ROM: ${err.message}. Please try another file.`, 5000);
            statusDiv.textContent = 'Error loading ROM.';
            console.error(err);
        }
    };
    reader.onerror = (e) => {
        showToast('Error reading ROM file.', 5000);
        statusDiv.textContent = 'Error reading ROM file.';
        console.error('File reading error', e);
    };
    reader.readAsBinaryString(file);
});