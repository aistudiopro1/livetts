// app.js - Gemini Live TTS Studio with Real-time Audio Spectrum & IndexedDB Persistence

// UI Elements
const apiKeyInput = document.getElementById('apiKeyInput');
const toggleKeyVisibility = document.getElementById('toggleKeyVisibility');
const saveKeyBtn = document.getElementById('saveKeyBtn');
const keySavedIndicator = document.getElementById('keySavedIndicator');

const modelSelect = document.getElementById('modelSelect');
const voiceSelect = document.getElementById('voiceSelect');
const styleSelect = document.getElementById('styleSelect');
const stylePills = document.getElementById('stylePills');
const connectBtn = document.getElementById('connectBtn');
const connectionStatus = document.getElementById('connectionStatus');

const textInput = document.getElementById('textInput');
const sendBtn = document.getElementById('sendBtn');
const chatHistory = document.getElementById('chatHistory');
const clearHistoryBtn = document.getElementById('clearHistoryBtn');
const charCount = document.getElementById('charCount');
const historySearchInput = document.getElementById('historySearchInput');
const historyCountBadge = document.getElementById('historyCountBadge');

// Application State
let ws = null;
let audioCtx = null;
let analyser = null;
let visualizerAnimationId = null;
let nextPlayTime = 0;
const SAMPLE_RATE = 24000; // Gemini Live API outputs 24kHz audio

// Audio Buffering for Current Response
let currentTurnPcmBuffers = [];
let activeHistoryItem = null;
let activeWavBlob = null;
let activeTextPrompt = '';

// ─── IndexedDB Settings & Configuration ──────────────────────────────────────

const DB_NAME = 'GeminiTtsDeployDB';
const DB_VERSION = 1;
const CONFIG_STORE = 'config';
const HISTORY_STORE = 'history';

// Open IndexedDB Connection
function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(CONFIG_STORE)) {
        db.createObjectStore(CONFIG_STORE);
      }
      if (!db.objectStoreNames.contains(HISTORY_STORE)) {
        db.createObjectStore(HISTORY_STORE, { keyPath: 'id', autoIncrement: true });
      }
    };

    request.onsuccess = (e) => resolve(e.target.result);
    request.onerror = (e) => reject(e.target.error);
  });
}

// Get API Key from Database
async function getApiKey() {
  try {
    const db = await openDatabase();
    return new Promise((resolve) => {
      const tx = db.transaction(CONFIG_STORE, 'readonly');
      const store = tx.objectStore(CONFIG_STORE);
      const request = store.get('api_key');
      request.onsuccess = () => resolve(request.result || localStorage.getItem('gemini_api_key') || '');
      request.onerror = () => resolve(localStorage.getItem('gemini_api_key') || '');
    });
  } catch (err) {
    console.warn('IndexedDB fallback for API key:', err);
    return localStorage.getItem('gemini_api_key') || '';
  }
}

// Save API Key to Database
async function saveApiKey(key) {
  localStorage.setItem('gemini_api_key', key);
  try {
    const db = await openDatabase();
    return new Promise((resolve) => {
      const tx = db.transaction(CONFIG_STORE, 'readwrite');
      const store = tx.objectStore(CONFIG_STORE);
      const request = store.put(key, 'api_key');
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
    });
  } catch (err) {
    console.warn('IndexedDB save key fallback:', err);
  }
}

// Get All History Items
async function getHistory() {
  try {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(HISTORY_STORE, 'readonly');
      const store = tx.objectStore(HISTORY_STORE);
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.error('Error reading history from IndexedDB:', err);
    return [];
  }
}

// Add History Item to Database
async function addHistoryItem(item) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HISTORY_STORE, 'readwrite');
    const store = tx.objectStore(HISTORY_STORE);
    const request = store.add(item);
    request.onsuccess = (e) => resolve(e.target.result);
    request.onerror = () => reject(request.error);
  });
}

// Delete Single History Item
async function deleteHistoryItem(id) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HISTORY_STORE, 'readwrite');
    const store = tx.objectStore(HISTORY_STORE);
    const request = store.delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

// Clear History Store
async function clearHistoryStore() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HISTORY_STORE, 'readwrite');
    const store = tx.objectStore(HISTORY_STORE);
    const request = store.clear();
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

// ─── App Initialization ──────────────────────────────────────────────────────

window.addEventListener('DOMContentLoaded', async () => {
  // Load saved credentials
  const savedKey = await getApiKey();
  if (savedKey) {
    apiKeyInput.value = savedKey;
    showSavedIndicator();
  }

  // Init Tone Style Pill buttons
  initStylePills();

  // Init Presets
  initPresets();

  // Init History Search Filter
  initHistorySearch();

  // Load past history
  await loadAndRenderHistory();

  // Start Idle Visualizer Loop
  initVisualizer();
});

// Character counter & inputs
textInput.addEventListener('input', updateCharCount);
function updateCharCount() {
  const count = textInput.value.length;
  charCount.textContent = `${count} character${count !== 1 ? 's' : ''}`;
}

// Save Key Button
saveKeyBtn.addEventListener('click', async () => {
  const key = apiKeyInput.value.trim();
  await saveApiKey(key);
  showSavedIndicator();
});

function showSavedIndicator() {
  keySavedIndicator.classList.remove('hidden');
  setTimeout(() => {
    keySavedIndicator.classList.add('hidden');
  }, 2500);
}

// Toggle key visibility
toggleKeyVisibility.addEventListener('click', () => {
  const type = apiKeyInput.type === 'password' ? 'text' : 'password';
  apiKeyInput.type = type;
  const icon = toggleKeyVisibility.querySelector('i');
  icon.setAttribute('data-lucide', type === 'password' ? 'eye' : 'eye-off');
  lucide.createIcons();
});

// Style Pills Synchronizer
function initStylePills() {
  if (!stylePills) return;
  const pills = stylePills.querySelectorAll('.style-pill');
  pills.forEach(pill => {
    pill.addEventListener('click', () => {
      pills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      const val = pill.getAttribute('data-value');
      styleSelect.value = val;
    });
  });
}

// Preset Chips Quick Fill
function initPresets() {
  const presetChips = document.querySelectorAll('.preset-chip');
  presetChips.forEach(chip => {
    chip.addEventListener('click', () => {
      const text = chip.getAttribute('data-text');
      if (text) {
        textInput.value = text;
        updateCharCount();
        if (!textInput.disabled) {
          textInput.focus();
        }
      }
    });
  });
}

// Search Filter in History
function initHistorySearch() {
  if (!historySearchInput) return;
  historySearchInput.addEventListener('input', () => {
    const query = historySearchInput.value.toLowerCase().trim();
    const turns = chatHistory.querySelectorAll('.chat-turn');
    turns.forEach(turn => {
      const content = turn.querySelector('.turn-content')?.textContent.toLowerCase() || '';
      if (content.includes(query)) {
        turn.style.display = 'flex';
      } else {
        turn.style.display = 'none';
      }
    });
  });
}

// Update History Count Badge
function updateHistoryBadge() {
  if (!historyCountBadge) return;
  const count = chatHistory.querySelectorAll('.chat-turn').length;
  historyCountBadge.textContent = `${count} item${count !== 1 ? 's' : ''}`;
}

// Clear History Event
clearHistoryBtn.addEventListener('click', async () => {
  if (confirm('Are you sure you want to clear your entire speech library?')) {
    await clearHistoryStore();
    renderEmptyState();
  }
});

function renderEmptyState() {
  chatHistory.innerHTML = `
    <div class="empty-state">
      <div class="empty-icon-ring">
        <i data-lucide="mic-off" class="empty-icon"></i>
      </div>
      <h3>No Audio Generated Yet</h3>
      <p>Connect your Gemini API key, click <strong>Start Live Session</strong>, and type sentences below to synthesize real-time speech.</p>
    </div>
  `;
  updateHistoryBadge();
  lucide.createIcons();
}

// ─── Real-Time Audio Visualizer (Web Audio API Spectrum) ──────────────────────

function initVisualizer() {
  const canvas = document.getElementById('visualizerCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const liveDot = document.getElementById('visualizerLiveDot');

  function draw() {
    visualizerAnimationId = requestAnimationFrame(draw);

    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);

    let dataArray;
    if (analyser) {
      const bufferLength = analyser.frequencyBinCount;
      dataArray = new Uint8Array(bufferLength);
      analyser.getByteFrequencyData(dataArray);
    } else {
      dataArray = new Uint8Array(24);
    }

    const bars = 24;
    const barWidth = (width / bars) - 3;
    let hasActiveAudio = false;

    for (let i = 0; i < bars; i++) {
      let val = dataArray[i] || 0;
      let barHeight = (val / 255) * (height - 8);

      // If idle/no audio playing, draw gentle subtle ambient resting waves
      if (barHeight < 3) {
        const time = Date.now() * 0.003;
        barHeight = Math.sin(time + i * 0.4) * 3 + 4;
      } else {
        hasActiveAudio = true;
      }

      const x = i * (barWidth + 3);
      const y = height - barHeight;

      // Linear Neon Gradient
      const gradient = ctx.createLinearGradient(0, height, 0, 0);
      gradient.addColorStop(0, 'rgba(99, 102, 241, 0.9)');
      gradient.addColorStop(1, 'rgba(236, 72, 153, 0.9)');

      ctx.fillStyle = gradient;

      // Rounded bar top
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(x, y, barWidth, Math.max(barHeight, 3), [4, 4, 0, 0]);
      } else {
        ctx.fillRect(x, y, barWidth, Math.max(barHeight, 3));
      }
      ctx.fill();
    }

    if (liveDot) {
      if (hasActiveAudio && ws && ws.readyState === WebSocket.OPEN) {
        liveDot.classList.add('active');
      } else {
        liveDot.classList.remove('active');
      }
    }
  }

  draw();
}

// ─── WebSocket Session Management ───────────────────────────────────────────

connectBtn.addEventListener('click', () => {
  if (ws && ws.readyState === WebSocket.OPEN) {
    disconnectSession();
  } else {
    connectSession();
  }
});

sendBtn.addEventListener('click', sendTextPrompt);
textInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendTextPrompt();
  }
});

async function connectSession() {
  const apiKey = apiKeyInput.value.trim();
  if (!apiKey) {
    alert('Please enter your Gemini API Key first.');
    apiKeyInput.focus();
    return;
  }

  const model = modelSelect.value;
  const voice = voiceSelect.value;
  const style = styleSelect.value;

  updateStatus('connecting');

  // Establish connection directly to Google API Endpoint
  const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key=${apiKey}`;

  ws = new WebSocket(wsUrl);
  ws.binaryType = 'arraybuffer';

  // Initialize Web Audio Context & Analyser
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (!analyser) {
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 64;
    analyser.smoothingTimeConstant = 0.8;
  }

  nextPlayTime = 0;

  ws.onopen = () => {
    updateStatus('connected');
    enableInput(true);

    // Send Bidi Live Session Setup Request
    sendSetupMessage(model, voice, style);

    addSystemTurn('Live Session started! Type any text below to synthesize speech instantly.');
  };

  ws.onmessage = async (event) => {
    let jsonData = '';
    if (event.data instanceof ArrayBuffer) {
      jsonData = new TextDecoder().decode(event.data);
    } else {
      jsonData = event.data;
    }

    try {
      const data = JSON.parse(jsonData);
      handleServerEvent(data);
    } catch (err) {
      console.error('Error parsing JSON message:', err, event.data);
    }
  };

  ws.onerror = (e) => {
    console.error('WebSocket error:', e);
    addErrorTurn('A WebSocket connection error occurred. Verify your API key and network connection.');
  };

  ws.onclose = (event) => {
    console.log('WebSocket closed:', event);
    updateStatus('disconnected');
    enableInput(false);
  };
}

function disconnectSession() {
  if (ws) {
    ws.close();
  }
  updateStatus('disconnected');
  enableInput(false);
}

// Send session configuration setup message
function sendSetupMessage(model, voice, style) {
  let styleInstruction = "Read the text exactly as written, including the English part and the Bangla part, and then stop.";
  if (style === 'calm') {
    styleInstruction = "Read the text in a calm, gentle, soft, and relaxed tone, exactly as written (including the English part and the Bangla part), and then stop.";
  } else if (style === 'slow') {
    styleInstruction = "Read the text in a slow, clear, measured, and deliberate pace, exactly as written (including the English part and the Bangla part), and then stop.";
  } else if (style === 'news') {
    styleInstruction = "Read the text in a formal, professional, clear, and authoritative news reporter style, exactly as written (including the English part and the Bangla part), and then stop.";
  } else if (style === 'teacher') {
    styleInstruction = "Read the text in a warm, welcoming, patient, and clear teacher tone, exactly as written (including the English part and the Bangla part), and then stop.";
  } else if (style === 'energetic') {
    styleInstruction = "Read the text in an energetic, enthusiastic, bright, and passionate tone, exactly as written (including the English part and the Bangla part), and then stop.";
  }

  const promptText =
    "You are a strict text-to-speech reader. Read aloud the exact sentences provided by the user " +
    "in English and Bangla (or other languages). " +
    "CRITICAL REQUIREMENT: Do not add any greetings, introductions, explanations, conversational filler, " +
    "or extra remarks. Do not say hello, welcome, or make any chit-chat. Start reading the text immediately, " +
    styleInstruction;

  const setupRequest = {
    setup: {
      model: `models/${model}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: voice
            }
          }
        }
      },
      systemInstruction: {
        parts: [
          {
            text: promptText
          }
        ]
      }
    }
  };

  ws.send(JSON.stringify(setupRequest));
}

// Send text realtime input chunk
function sendTextPrompt() {
  const text = textInput.value.trim();
  if (!text || !ws || ws.readyState !== WebSocket.OPEN) return;

  activeTextPrompt = text;

  // Add User turn to UI
  addUserTurn(text);

  // Send over WebSocket in the Bidi protocol input format
  const textRequest = {
    realtimeInput: {
      text: text
    }
  };

  ws.send(JSON.stringify(textRequest));

  // Clear input area
  textInput.value = '';
  updateCharCount();

  // Reset PCM buffers for the response
  currentTurnPcmBuffers = [];
  activeWavBlob = null;

  // Create placeholder turn for Gemini's response
  activeHistoryItem = addGeminiTurnPlaceholder();
}

// ─── Gemini Live Event Handler ──────────────────────────────────────────────

function handleServerEvent(data) {
  // Check for model turn parts (contains audio)
  const parts = data.serverContent?.modelTurn?.parts;
  if (parts?.length) {
    for (const part of parts) {
      if (part.inlineData && part.inlineData.data) {
        // inlineData.data is a base64 encoded string containing PCM 24kHz mono audio
        playAndBufferBase64Audio(part.inlineData.data);
      }
    }
  }

  // Check for turn completion
  if (data.serverContent?.turnComplete) {
    finalizeTurnSpeech();
  }
}

// Play and Buffer the incoming base64 PCM data
function playAndBufferBase64Audio(base64Data) {
  const binaryString = atob(base64Data);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  const int16Array = new Int16Array(bytes.buffer);
  const float32Array = new Float32Array(int16Array.length);
  for (let i = 0; i < int16Array.length; i++) {
    float32Array[i] = int16Array[i] / 32768.0;
  }

  currentTurnPcmBuffers.push(float32Array);

  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }

  const audioBuffer = audioCtx.createBuffer(1, float32Array.length, SAMPLE_RATE);
  audioBuffer.copyToChannel(float32Array, 0);

  const source = audioCtx.createBufferSource();
  source.buffer = audioBuffer;

  // Connect through Analyser node for live spectrum animation
  if (analyser) {
    source.connect(analyser);
    analyser.connect(audioCtx.destination);
  } else {
    source.connect(audioCtx.destination);
  }

  const currentTime = audioCtx.currentTime;
  if (nextPlayTime < currentTime) {
    nextPlayTime = currentTime;
  }

  source.start(nextPlayTime);
  nextPlayTime += audioBuffer.duration;
}

// Finalize generation and save to IndexedDB
async function finalizeTurnSpeech() {
  if (!activeHistoryItem || currentTurnPcmBuffers.length === 0) return;

  const totalLength = currentTurnPcmBuffers.reduce((sum, buf) => sum + buf.length, 0);
  const combinedPcm = new Float32Array(totalLength);
  let offset = 0;
  for (const buf of currentTurnPcmBuffers) {
    combinedPcm.set(buf, offset);
    offset += buf.length;
  }

  activeWavBlob = float32ToWav(combinedPcm, SAMPLE_RATE);

  const historyRecord = {
    timestamp: Date.now(),
    text: activeTextPrompt,
    voice: voiceSelect.value,
    model: modelSelect.value,
    audioBlob: activeWavBlob
  };

  const savedId = await addHistoryItem(historyRecord);

  activeHistoryItem.setAttribute('data-id', savedId);

  const audioUrl = URL.createObjectURL(activeWavBlob);
  renderAudioControls(activeHistoryItem, audioUrl, savedId);
  updateHistoryBadge();
}

// Renders the play/pause progress controls and download buttons in the bubble
function renderAudioControls(element, audioUrl, recordId) {
  const contentEl = element.querySelector('.turn-content');
  contentEl.textContent = activeTextPrompt || 'Speech synthesis completed.';
  contentEl.classList.remove('placeholder-text');

  const controlsContainer = document.createElement('div');
  controlsContainer.className = 'audio-controls';
  controlsContainer.innerHTML = `
    <button class="play-pause-btn" title="Play">
      <i data-lucide="play"></i>
    </button>
    <div class="audio-progress-bar">
      <div class="audio-progress-fill"></div>
    </div>
    <span class="audio-duration">0:00 / 0:00</span>
    <a href="${audioUrl}" download="gemini-speech.wav" class="download-audio-btn">
      <i data-lucide="download"></i> Download WAV
    </a>
  `;
  element.appendChild(controlsContainer);

  // Header Actions
  const headerActions = element.querySelector('.turn-actions');
  if (headerActions) {
    const copyBtn = document.createElement('button');
    copyBtn.className = 'action-icon-btn';
    copyBtn.title = 'Copy text';
    copyBtn.innerHTML = '<i data-lucide="copy"></i>';
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(contentEl.textContent);
      copyBtn.innerHTML = '<i data-lucide="check"></i>';
      setTimeout(() => {
        copyBtn.innerHTML = '<i data-lucide="copy"></i>';
        lucide.createIcons();
      }, 1500);
      lucide.createIcons();
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'action-icon-btn delete-hover';
    deleteBtn.title = 'Delete item';
    deleteBtn.innerHTML = '<i data-lucide="trash-2"></i>';
    deleteBtn.addEventListener('click', async () => {
      if (confirm('Delete this speech clip?')) {
        await deleteHistoryItem(recordId);
        element.remove();
        updateHistoryBadge();
        if (chatHistory.querySelectorAll('.chat-turn').length === 0) {
          renderEmptyState();
        }
      }
    });

    headerActions.appendChild(copyBtn);
    headerActions.appendChild(deleteBtn);
  }

  lucide.createIcons();
  setupLocalAudioEvents(controlsContainer, audioUrl);
}

// Setup play-pause bar events
function setupLocalAudioEvents(container, url) {
  const audio = new Audio(url);
  const playBtn = container.querySelector('.play-pause-btn');
  const progressFill = container.querySelector('.audio-progress-fill');
  const progressBar = container.querySelector('.audio-progress-bar');
  const durationSpan = container.querySelector('.audio-duration');

  const updateDurationDisplay = () => {
    if (!isNaN(audio.duration)) {
      durationSpan.textContent = `${formatTime(audio.currentTime)} / ${formatTime(audio.duration)}`;
    }
  };

  audio.addEventListener('loadedmetadata', updateDurationDisplay);

  playBtn.addEventListener('click', () => {
    if (audio.paused) {
      audio.play();
      playBtn.innerHTML = '<i data-lucide="pause"></i>';
    } else {
      audio.pause();
      playBtn.innerHTML = '<i data-lucide="play"></i>';
    }
    lucide.createIcons();
  });

  audio.addEventListener('timeupdate', () => {
    const pct = (audio.currentTime / audio.duration) * 100;
    progressFill.style.width = `${pct}%`;
    updateDurationDisplay();
  });

  audio.addEventListener('ended', () => {
    playBtn.innerHTML = '<i data-lucide="play"></i>';
    progressFill.style.width = '0%';
    lucide.createIcons();
    audio.currentTime = 0;
    updateDurationDisplay();
  });

  progressBar.addEventListener('click', (e) => {
    const rect = progressBar.getBoundingClientRect();
    const pos = (e.clientX - rect.left) / rect.width;
    audio.currentTime = pos * audio.duration;
    updateDurationDisplay();
  });

  if (audio.readyState >= 1) {
    updateDurationDisplay();
  }
}

function formatTime(secs) {
  if (isNaN(secs)) return '0:00';
  const minutes = Math.floor(secs / 60);
  const seconds = Math.floor(secs % 60);
  return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
}

// ─── Render and History Management ──────────────────────────────────────────

async function loadAndRenderHistory() {
  const items = await getHistory();
  if (items && items.length > 0) {
    removeEmptyState();
    chatHistory.innerHTML = '';
    items.sort((a, b) => a.timestamp - b.timestamp);

    for (const item of items) {
      renderHistoryItem(item);
    }
    updateHistoryBadge();
  } else {
    renderEmptyState();
  }
}

function renderHistoryItem(item) {
  const turnEl = document.createElement('div');
  turnEl.className = 'chat-turn turn-gemini';
  turnEl.setAttribute('data-id', item.id);

  const timeStr = new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  turnEl.innerHTML = `
    <div class="turn-header">
      <div class="turn-role-badges">
        <span class="role-tag"><i data-lucide="sparkles"></i> TEACHER</span>
        <span class="voice-badge">${item.voice}</span>
        <span class="time-stamp">${timeStr}</span>
      </div>
      <div class="turn-actions"></div>
    </div>
    <div class="turn-content">${escapeHtml(item.text)}</div>
  `;
  chatHistory.appendChild(turnEl);

  if (item.audioBlob) {
    const audioUrl = URL.createObjectURL(item.audioBlob);
    renderAudioControls(turnEl, audioUrl, item.id);
  }
}

// Status badge helper
function updateStatus(state) {
  connectionStatus.className = `status ${state}`;
  if (state === 'connected') {
    connectionStatus.textContent = 'Live Session Active';
    connectBtn.className = 'btn primary-btn session-btn connected-state';
    connectBtn.querySelector('span').textContent = 'Stop Session';
    connectBtn.querySelector('.btn-icon').setAttribute('data-lucide', 'square');
    modelSelect.disabled = true;
    voiceSelect.disabled = true;
  } else if (state === 'connecting') {
    connectionStatus.textContent = 'Connecting...';
    connectBtn.className = 'btn primary-btn session-btn disabled';
    connectBtn.querySelector('span').textContent = 'Connecting...';
    connectBtn.querySelector('.btn-icon').setAttribute('data-lucide', 'loader-2');
    modelSelect.disabled = true;
    voiceSelect.disabled = true;
  } else {
    connectionStatus.textContent = 'Disconnected';
    connectBtn.className = 'btn primary-btn session-btn btn-pulse';
    connectBtn.querySelector('span').textContent = 'Start Live Session';
    connectBtn.querySelector('.btn-icon').setAttribute('data-lucide', 'power');
    modelSelect.disabled = false;
    voiceSelect.disabled = false;
  }
  lucide.createIcons();
}

function enableInput(enabled) {
  textInput.disabled = !enabled;
  sendBtn.disabled = !enabled;
  if (enabled) {
    textInput.placeholder = "Enter text to synthesize... (e.g. 'I am happy. — আমি সুখী।')";
    textInput.focus();
  } else {
    textInput.placeholder = "Click 'Start Live Session' above to activate speech synthesis console...";
  }
}

function removeEmptyState() {
  const emptyState = chatHistory.querySelector('.empty-state');
  if (emptyState) {
    emptyState.remove();
  }
}

function scrollToBottom() {
  chatHistory.scrollTop = chatHistory.scrollHeight;
}

function addSystemTurn(message) {
  removeEmptyState();
  const turnEl = document.createElement('div');
  turnEl.className = 'chat-turn turn-gemini';
  turnEl.innerHTML = `
    <div class="turn-header">
      <div class="turn-role-badges">
        <span class="role-tag" style="color: var(--color-primary-light);"><i data-lucide="info"></i> SYSTEM</span>
      </div>
    </div>
    <div class="turn-content" style="color: var(--color-text-main); font-size: 12px;">${message}</div>
  `;
  chatHistory.appendChild(turnEl);
  updateHistoryBadge();
  lucide.createIcons();
  scrollToBottom();
}

function addErrorTurn(message) {
  removeEmptyState();
  const turnEl = document.createElement('div');
  turnEl.className = 'chat-turn turn-gemini';
  turnEl.style.borderColor = 'var(--border-error)';
  turnEl.innerHTML = `
    <div class="turn-header">
      <div class="turn-role-badges">
        <span class="role-tag" style="color: var(--color-error);"><i data-lucide="alert-triangle"></i> ERROR</span>
      </div>
    </div>
    <div class="turn-content" style="color: var(--color-error); font-size: 13px;">${message}</div>
  `;
  chatHistory.appendChild(turnEl);
  updateHistoryBadge();
  lucide.createIcons();
  scrollToBottom();
}

function addUserTurn(message) {
  removeEmptyState();
  const turnEl = document.createElement('div');
  turnEl.className = 'chat-turn turn-user';
  turnEl.innerHTML = `
    <div class="turn-header">
      <div class="turn-role-badges">
        <span class="role-tag"><i data-lucide="user"></i> YOU</span>
      </div>
      <div class="turn-actions">
        <button class="action-icon-btn" title="Copy text" onclick="navigator.clipboard.writeText(this.closest('.chat-turn').querySelector('.turn-content').textContent)">
          <i data-lucide="copy"></i>
        </button>
      </div>
    </div>
    <div class="turn-content">${escapeHtml(message)}</div>
  `;
  chatHistory.appendChild(turnEl);
  updateHistoryBadge();
  lucide.createIcons();
  scrollToBottom();
}

function addGeminiTurnPlaceholder() {
  removeEmptyState();
  const turnEl = document.createElement('div');
  turnEl.className = 'chat-turn turn-gemini';
  turnEl.innerHTML = `
    <div class="turn-header">
      <div class="turn-role-badges">
        <span class="role-tag"><i data-lucide="sparkles"></i> TEACHER</span>
        <span class="voice-badge">${voiceSelect.value}</span>
      </div>
      <div class="turn-actions"></div>
    </div>
    <div class="turn-content placeholder-text">
      <i data-lucide="loader-2" class="spin-icon"></i> Synthesizing 24kHz Audio...
    </div>
  `;
  chatHistory.appendChild(turnEl);
  updateHistoryBadge();
  lucide.createIcons();
  scrollToBottom();
  return turnEl;
}

function escapeHtml(unsafe) {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// ─── WAV Array Encoder Utility ────────────────────────────────────────────────

function float32ToWav(buffer, sampleRate) {
  const bufferLength = buffer.length;
  const wavBuffer = new ArrayBuffer(44 + bufferLength * 2);
  const view = new DataView(wavBuffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + bufferLength * 2, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, 'data');
  view.setUint32(40, bufferLength * 2, true);

  let offset = 44;
  for (let i = 0; i < buffer.length; i++, offset += 2) {
    let s = Math.max(-1, Math.min(1, buffer[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
  }

  return new Blob([view], { type: 'audio/wav' });
}

function writeString(view, offset, string) {
  for (let i = 0; i < string.length; i++) {
    view.setUint8(offset + i, string.charCodeAt(i));
  }
}
