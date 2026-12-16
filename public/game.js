// Investment Clash - Client Logic

const socket = io({
  transports: ['polling', 'websocket']
});

// 監聽伺服器連線狀態，方便除錯與提示玩家
const SESSION_KEY = 'invest-game-session';
function saveSession(roomCode, token, username) {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify({ roomCode, token, username })); } catch (e) {}
}
function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
}

socket.on('connect', () => {
  console.log('Successfully connected to game server.');
  // Try to resume a previous seat (disconnect / page refresh).
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) {}
  if (saved && saved.roomCode && saved.token && !localState.roomCode) {
    localState.username = saved.username || '';
    socket.emit('rejoin_room', { roomCode: saved.roomCode, token: saved.token });
  }
});

socket.on('rejoin_failed', () => { clearSession(); });

socket.on('rejoin_state', (state) => {
  localState.roomCode = state.roomCode;
  localState.selfId = state.self.id;
  localState.isHost = state.self.isHost;
  localState.username = state.self.name;
  summaryTarget.innerText = formatMoney(state.settings.targetNetWorth);
  summaryRounds.innerText = `${state.settings.maxRounds} 回合`;
  summaryTimer.innerText = `${state.settings.turnDuration} 秒`;
  maxRoundsNumber.innerText = state.settings.maxRounds;
  if (state.status === 'lobby') {
    setupWaitingRoom(state.roomCode, state.self, state.settings);
    showNotification('已回到房間大廳！', 'success');
    return;
  }
  if (state.status !== 'playing') { clearSession(); return; }
  lobbyScreen.classList.add('hidden');
  gameScreen.classList.remove('hidden');
  localState.round = state.round;
  localState.marketPrices = state.market.prices;
  localState.marketHistory = state.market.history;
  localState.locked = !!state.self.locked;
  updateLocalPlayerState(state.self);
  updateGlobalSettingsUI(state.events);
  updateLeaderboard(state.players);
  updateMarketTable();
  drawPriceChart(localState.selectedAssetKey);
  updateCardsShopUI();
  updateInventoryUI();
  updateTargetSelectors(state.players);
  calculateProjectedSummary();
  if (localState.locked) {
    disableTradingInputs(true);
    btnResetActions.disabled = true;
    btnLockTurn.classList.add('hidden');
    lockedMsg.classList.remove('hidden');
  }
  showNotification('已重新連線，回到遊戲！', 'success');
});

socket.on('disconnect', () => {
  console.warn('Disconnected from game server.');
  showNotification('與遊戲伺服器中斷連線，請檢查後端服務是否關閉！', 'error');
});

socket.on('connect_error', (error) => {
  console.error('Connection error:', error);
  showNotification('無法連線至遊戲伺服器，請確認您已在終端機啟動 Node 服務！', 'error');
});

// Asset Info Mapping (matching server.js)
const ASSET_NAMES = {
  StockA: '科技巨頭 (Stock A)',
  StockB: '藍籌權值 (Stock B)',
  StockC: '民生公用 (Stock C)',
  Gold: '避險黃金 (Gold)',
  Oil: '原油期貨 (Oil)',
  RealEstate: '精華地段房產 (Real Estate)'
};

const CARD_DATA = {
  hacker: { name: '駭客入侵卡', cost: 10000, desc: '竊取目標玩家 10% 的現金。', requiresTargetPlayer: true, requiresTargetAsset: false },
  property_dump: { name: '低價房產拋售卡', cost: 5000, desc: '使下一回合房地產價格下跌 25%（打擊房地產持有者）。', requiresTargetPlayer: false, requiresTargetAsset: false },
  tax_audit: { name: '查稅申報卡', cost: 8000, desc: '強制目標玩家支付其總資產（不含現金）的 5% 作為稅金。', requiresTargetPlayer: true, requiresTargetAsset: false },
  rumor: { name: '謠言卡', cost: 4000, desc: '使指定股票在下一回合價格大跌 25%。', requiresTargetPlayer: false, requiresTargetAsset: true },
  pump: { name: '拉抬股價卡', cost: 6000, desc: '使指定股票在下一回合價格上漲 20%。', requiresTargetPlayer: false, requiresTargetAsset: true },
  freeze: { name: '交易凍結卡', cost: 7000, desc: '凍結目標玩家，使其下一回合無法買賣指定資產。', requiresTargetPlayer: true, requiresTargetAsset: true },
  insider: { name: '內線交易卡', cost: 3000, desc: '提前得知下一回合將發生的隨機事件（65%機率準確，35%機率獲得假消息或相反情報）。', requiresTargetPlayer: false, requiresTargetAsset: false },
  shield: { name: '保險護盾卡', cost: 5000, desc: '自動抵擋一次惡意攻擊，或免除一次負面事件的資產損失（購買時立即生效）。', requiresTargetPlayer: false, requiresTargetAsset: false }
};

// Local Client State
let localState = {
  roomCode: '',
  selfId: '',
  isHost: false,
  username: '',
  cash: 0,
  netWorth: 0,
  shieldCount: 0,
  frozenAssets: [],
  assets: { StockA: 0, StockB: 0, StockC: 0, Gold: 0, Oil: 0, RealEstate: 0 },
  cards: { hacker: 0, property_dump: 0, tax_audit: 0, rumor: 0, pump: 0, freeze: 0, insider: 0, shield: 0 },
  
  // Pending actions for the current turn
  pendingBuy: { StockA: 0, StockB: 0, StockC: 0, Gold: 0, Oil: 0, RealEstate: 0 },
  pendingSell: { StockA: 0, StockB: 0, StockC: 0, Gold: 0, Oil: 0, RealEstate: 0 },
  queuedCards: [], // cards scheduled to play this turn: { cardType, targetPlayerId, targetAsset }
  
  marketPrices: {},
  marketHistory: {},
  activePlayers: [], // list of player info for targeting
  
  selectedAssetKey: 'StockA', // default chart asset
  locked: false,
  round: 1
};

// UI Elements - Lobby
const lobbyScreen = document.getElementById('lobby-screen');
const usernameInput = document.getElementById('username-input');
const roomCodeInput = document.getElementById('room-code-input');
const btnJoinRoom = document.getElementById('btn-join-room');
const btnShowCreate = document.getElementById('btn-show-create');
const createSettingsPanel = document.getElementById('create-settings-panel');
const lobbyFormPanel = document.getElementById('lobby-form-panel');
const btnConfirmCreate = document.getElementById('btn-confirm-create');
const btnCancelCreate = document.getElementById('btn-cancel-create');
const waitingRoomPanel = document.getElementById('waiting-room-panel');
const roomCodeDisplay = document.getElementById('room-code-display');
const playerMinCount = document.getElementById('player-count');
const lobbyPlayerList = document.getElementById('lobby-player-list');
const summaryTarget = document.getElementById('summary-target');
const summaryRounds = document.getElementById('summary-rounds');
const summaryTimer = document.getElementById('summary-timer');
const btnStartGame = document.getElementById('btn-start-game');
const waitHostMsg = document.getElementById('wait-host-msg');

// UI Elements - Game
const gameScreen = document.getElementById('game-screen');
const gameRoomCode = document.getElementById('game-room-code');
const currentRoundNumber = document.getElementById('current-round-number');
const maxRoundsNumber = document.getElementById('max-rounds-number');
const timerText = document.getElementById('timer-text');
const timerProgress = document.getElementById('timer-progress');
const activeEventCard = document.getElementById('active-event-card');
const eventNameEl = document.getElementById('event-name');
const eventDescEl = document.getElementById('event-desc');
const leaderboardList = document.getElementById('leaderboard-list');

// Personal status info
const myNameEl = document.getElementById('my-name');
const myNetWorthEl = document.getElementById('my-net-worth');
const myCashEl = document.getElementById('my-cash');
const myShieldsEl = document.getElementById('my-shields');
const myFreezesEl = document.getElementById('my-freezes');

// Market & Chart
const marketTbody = document.getElementById('market-tbody');
const chartAssetName = document.getElementById('chart-asset-name');
const priceCanvas = document.getElementById('price-chart');
const priceChartCtx = priceCanvas.getContext('2d');

// Cards & Shop
const tabShopBtn = document.getElementById('tab-shop-btn');
const tabInventoryBtn = document.getElementById('tab-inventory-btn');
const cardsShopView = document.getElementById('cards-shop-view');
const cardsInventoryView = document.getElementById('cards-inventory-view');
const cardsShopContainer = document.getElementById('cards-shop-container');
const inventoryContainer = document.getElementById('inventory-container');
const inventoryCountBadge = document.getElementById('inventory-count');

// Card Playing Target panel
const selectedSecCardName = document.getElementById('selected-card-name');
const selectedSecCardDesc = document.getElementById('selected-card-desc');
const targetPlayerControl = document.getElementById('target-player-control');
const targetPlayerSelect = document.getElementById('target-player-select');
const targetAssetControl = document.getElementById('target-asset-control');
const targetAssetSelect = document.getElementById('target-asset-select');
const btnPlayCard = document.getElementById('btn-play-card');
const insiderResultBox = document.getElementById('insider-result');
const insiderText = document.getElementById('insider-text');

// Bottom panels
const logsContainer = document.getElementById('logs-container');
const pendingBuyCostEl = document.getElementById('pending-buy-cost');
const pendingSellIncomeEl = document.getElementById('pending-sell-income');
const projectedCashEl = document.getElementById('projected-cash');
const btnResetActions = document.getElementById('btn-reset-actions');
const btnLockTurn = document.getElementById('btn-lock-turn');
const lockedMsg = document.getElementById('locked-msg');

// Gameover Overlay
const gameoverScreen = document.getElementById('gameover-screen');
const winnerListEl = document.getElementById('winner-list');
const finalRankingsTbody = document.getElementById('final-rankings-tbody');
const gameoverLogsContainer = document.getElementById('gameover-logs-container');
const btnReturnLobby = document.getElementById('btn-return-lobby');

// Currently selected card for playing
let selectedInventoryCardType = null;

// ==========================================
// TOAST NOTIFICATIONS & UTILS
// ==========================================
function showNotification(message, type = 'info') {
  const toast = document.getElementById('notification');
  toast.innerText = message;
  toast.className = 'notification-toast';
  if (type === 'error') toast.classList.add('error');
  if (type === 'success') toast.classList.add('success');
  
  toast.classList.remove('hidden');
  
  // Slide out after 3.5 seconds
  setTimeout(() => {
    toast.classList.add('hidden');
  }, 3500);
}

function formatMoney(amount) {
  return '$' + Math.round(amount).toLocaleString();
}

// ==========================================
// LOBBY EVENT LISTENERS & LOGIC
// ==========================================
btnShowCreate.addEventListener('click', () => {
  lobbyFormPanel.classList.add('hidden');
  createSettingsPanel.classList.remove('hidden');
});

btnCancelCreate.addEventListener('click', () => {
  createSettingsPanel.classList.add('hidden');
  lobbyFormPanel.classList.remove('hidden');
});

// Create Room Action
btnConfirmCreate.addEventListener('click', () => {
  const username = usernameInput.value.trim();
  if (!username) {
    return showNotification('請先輸入您的暱稱！', 'error');
  }

  const settings = {
    targetNetWorth: parseInt(document.getElementById('target-networth-select').value),
    maxRounds: parseInt(document.getElementById('max-rounds-select').value),
    turnDuration: parseInt(document.getElementById('turn-duration-select').value)
  };

  localState.username = username;
  socket.emit('create_room', { username, settings });
});

// Join Room Action
btnJoinRoom.addEventListener('click', () => {
  const username = usernameInput.value.trim();
  const roomCode = roomCodeInput.value.trim().toUpperCase();

  if (!username) {
    return showNotification('請先輸入您的暱稱！', 'error');
  }
  if (!roomCode || roomCode.length !== 4) {
    return showNotification('請輸入正確的 4 位數房間代碼！', 'error');
  }

  localState.username = username;
  socket.emit('join_room', { username, roomCode });
});

// Host Starts Game
btnStartGame.addEventListener('click', () => {
  if (localState.isHost && localState.roomCode) {
    socket.emit('start_game', { roomCode: localState.roomCode });
  }
});

// Socket room callbacks
socket.on('room_created', ({ roomCode, player, token, settings }) => {
  showNotification('成功創建房間！', 'success');
  localState.selfId = player.id;
  saveSession(roomCode, token, player.name);
  setupWaitingRoom(roomCode, player, settings);
});

socket.on('room_joined', ({ roomCode, player, token, settings }) => {
  showNotification('成功加入房間！', 'success');
  localState.selfId = player.id;
  saveSession(roomCode, token, player.name);
  setupWaitingRoom(roomCode, player, settings);
});

socket.on('room_players_updated', ({ players }) => {
  lobbyPlayerList.innerHTML = '';
  playerMinCount.innerText = players.length;

  players.forEach(p => {
    const li = document.createElement('li');
    li.innerText = p.name;
    if (p.isHost) {
      const badge = document.createElement('span');
      badge.className = 'host-badge';
      badge.innerText = '房主';
      li.appendChild(badge);
    }
    lobbyPlayerList.appendChild(li);
  });
});

function setupWaitingRoom(roomCode, player, settings) {
  localState.roomCode = roomCode;
  localState.isHost = player.isHost;
  
  lobbyFormPanel.classList.add('hidden');
  createSettingsPanel.classList.add('hidden');
  waitingRoomPanel.classList.remove('hidden');
  
  roomCodeDisplay.innerText = roomCode;
  summaryTarget.innerText = formatMoney(settings.targetNetWorth);
  summaryRounds.innerText = `${settings.maxRounds} 回合`;
  summaryTimer.innerText = `${settings.turnDuration} 秒`;
  maxRoundsNumber.innerText = settings.maxRounds;

  if (player.isHost) {
    btnStartGame.classList.remove('hidden');
    waitHostMsg.classList.add('hidden');
  } else {
    btnStartGame.classList.add('hidden');
    waitHostMsg.classList.remove('hidden');
  }
}

socket.on('error_msg', ({ message }) => {
  showNotification(message, 'error');
});

// ==========================================
// GAME START & TURNS
// ==========================================
socket.on('game_started', ({ round, market, events, players, self }) => {
  showNotification('遊戲開始！祝您投資順利！', 'success');
  
  lobbyScreen.classList.add('hidden');
  gameScreen.classList.remove('hidden');
  
  localState.round = round;
  localState.marketPrices = market.prices;
  localState.marketHistory = market.history;
  
  if (self) localState.selfId = self.id;
  if (self) {
    updateLocalPlayerState(self);
  }
  
  updateGlobalSettingsUI(events);
  updateLeaderboard(players);
  updateMarketTable();
  drawPriceChart(localState.selectedAssetKey);
  updateCardsShopUI();
  updateInventoryUI();
  updateTargetSelectors(players);
  calculateProjectedSummary();
});

// Sync client state with server values
function updateLocalPlayerState(serverPlayer) {
  localState.cash = serverPlayer.cash;
  localState.netWorth = serverPlayer.netWorth;
  localState.shieldCount = serverPlayer.shieldCount;
  localState.frozenAssets = serverPlayer.frozenAssets || [];
  localState.assets = serverPlayer.assets;
  if (serverPlayer.cards) {
    localState.cards = serverPlayer.cards;
  }
  if (serverPlayer.shopCards) {
    localState.shopCards = serverPlayer.shopCards;
  }
  if (serverPlayer.boughtCardsThisTurn) {
    localState.boughtCardsThisTurn = serverPlayer.boughtCardsThisTurn;
  }
  
  // Render personal cards & status
  myNameEl.innerText = localState.username;
  myNetWorthEl.innerText = formatMoney(localState.netWorth);
  myCashEl.innerText = formatMoney(localState.cash);
  myShieldsEl.innerText = `🛡️ ${localState.shieldCount}`;
  myFreezesEl.innerText = localState.frozenAssets.length > 0 
    ? localState.frozenAssets.map(k => ASSET_NAMES[k].split(' ')[0]).join(', ')
    : '無';

  updateInventoryUI();
}

function updateGlobalSettingsUI(events) {
  gameRoomCode.innerText = localState.roomCode;
  currentRoundNumber.innerText = localState.round;
  
  // Set active event info
  const activeEvt = events.active;
  eventNameEl.innerText = activeEvt === 'normal_market' ? '正常市場狀態' : getEventName(activeEvt);
  eventDescEl.innerText = getEventDesc(activeEvt);

  // Styling based on event
  activeEventCard.className = 'event-banner flex-1';
  if (activeEvt === 'financial_crisis' || activeEvt === 'housing_crash') {
    activeEventCard.classList.add('crisis-event');
  } else if (activeEvt === 'housing_boom' || activeEvt === 'tech_breakthrough') {
    activeEventCard.classList.add('boom-event');
  } else if (activeEvt !== 'normal_market') {
    activeEventCard.classList.add('warn-event');
  }
}

function getEventName(key) {
  const names = {
    normal_market: '正常市場狀態',
    financial_crisis: '金融海嘯 📉',
    pandemic: '全球疫情爆發 😷',
    housing_boom: '房地產狂飆 🏢',
    housing_crash: '房市泡沫破裂 🧱',
    oil_crisis: '中東石油危機 🛢️',
    tech_breakthrough: 'AI科技大突破 🤖',
    inflation_surge: '惡性通貨膨脹 💸'
  };
  return names[key] || key;
}

function getEventDesc(key) {
  const descs = {
    normal_market: '市場無重大變故，價格隨交易與常態波動調整。',
    financial_crisis: '股市崩盤（-45%）、房產大跌（-35%），黃金避風港暴漲（+40%），定存利息減半。',
    pandemic: '科技股暴漲（+45%）、民生股下跌（-15%），石油期貨崩盤（-40%），房產下跌（-15%）。',
    housing_boom: '資金湧入房市，房產價格暴漲（+40%），股市資金失血輕微下跌（-10%）。',
    housing_crash: '房地產大跌（-40%），黃金小幅上漲（+15%）。',
    oil_crisis: '原油期貨價格飆漲（+60%），股市因通膨隱憂全面下跌（-15%）。',
    tech_breakthrough: '科技巨頭股暴漲（+50%），藍籌股上漲（+15%），原油因新能源預期下跌（-10%）。',
    inflation_surge: '現金定存利率降為 0%，黃金上漲（+30%），房產上漲（+20%），股市劇烈震盪。'
  };
  return descs[key] || '';
}

// Timer Updates
socket.on('timer_update', ({ timeRemaining }) => {
  timerText.innerText = timeRemaining;
  
  // Calculate percentage
  const duration = parseInt(summaryTimer.innerText);
  const pct = Math.max(0, Math.min(100, (timeRemaining / duration) * 100));
  timerProgress.setAttribute('stroke-dasharray', `${pct}, 100`);

  // Alert glow when timer is low
  if (timeRemaining <= 8) {
    timerProgress.style.stroke = 'var(--color-danger)';
    timerText.style.color = 'var(--color-danger)';
    document.getElementById('timer-box').style.animation = 'flashText 0.5s infinite alternate';
  } else {
    timerProgress.style.stroke = 'var(--color-primary)';
    timerText.style.color = 'var(--text-main)';
    document.getElementById('timer-box').style.animation = 'none';
  }
});

// Sync rival details on leaderboard updates
socket.on('leaderboard_updated', ({ players }) => {
  updateLeaderboard(players);
});

// ==========================================
// LEADERBOARD & INTERACTION TARGETS
// ==========================================
function updateLeaderboard(players) {
  // Sort players descending by Net Worth
  const sorted = [...players].sort((a, b) => b.netWorth - a.netWorth);
  
  leaderboardList.innerHTML = '';
  sorted.forEach((p, index) => {
    const isSelf = p.id === localState.selfId;
    
    const div = document.createElement('div');
    div.className = `leaderboard-item ${isSelf ? 'is-me' : ''}`;
    
    const rank = document.createElement('span');
    rank.className = 'rank-badge';
    rank.innerText = index + 1;
    div.appendChild(rank);
    
    const info = document.createElement('div');
    info.className = 'player-info-lbl';
    
    const nameSpan = document.createElement('span');
    nameSpan.className = 'player-name-lbl';
    nameSpan.innerText = p.name;
    
    if (!isSelf) {
      nameSpan.classList.add('clickable-name');
      nameSpan.style.cursor = 'pointer';
      nameSpan.style.textDecoration = 'underline';
      nameSpan.style.color = '#38bdf8';
      nameSpan.addEventListener('click', (e) => {
        e.stopPropagation();
        showPlayerAssetsModal(p.id);
      });
    }
    
    // Add shields count next to player name
    if (p.shieldCount > 0) {
      const shield = document.createElement('span');
      shield.className = 'shield-indicator-mini';
      shield.innerText = `🛡️x${p.shieldCount}`;
      nameSpan.appendChild(shield);
    }
    
    // Show frozen icon if player has assets frozen
    if (p.frozenAssets && p.frozenAssets.length > 0) {
      const freezeIcon = document.createElement('span');
      freezeIcon.title = `被凍結資產: ${p.frozenAssets.join(', ')}`;
      freezeIcon.innerText = '❄️';
      nameSpan.appendChild(freezeIcon);
    }

    info.appendChild(nameSpan);
    
    const nwSpan = document.createElement('span');
    nwSpan.className = 'player-networth-lbl';
    nwSpan.innerText = formatMoney(p.netWorth);
    info.appendChild(nwSpan);
    
    div.appendChild(info);
    
    const statusDiv = document.createElement('div');
    statusDiv.className = 'player-status-badge';
    
    const dot = document.createElement('span');
    dot.className = `lock-dot ${p.locked ? 'locked' : ''}`;
    dot.id = `lock-dot-${p.id}`;
    statusDiv.appendChild(dot);
    
    div.appendChild(statusDiv);
    leaderboardList.appendChild(div);
  });

  localState.activePlayers = players;
}

// Listen to other players locking status in real-time
socket.on('player_locked_status', ({ playerId, locked }) => {
  const dot = document.getElementById(`lock-dot-${playerId}`);
  if (dot) {
    if (locked) {
      dot.classList.add('locked');
    } else {
      dot.classList.remove('locked');
    }
  }
});

// Update Target Dropdowns for Card usage
function updateTargetSelectors(players) {
  targetPlayerSelect.innerHTML = '';
  players.forEach(p => {
    if (p.id !== localState.selfId) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.innerText = p.name;
      targetPlayerSelect.appendChild(opt);
    }
  });
  
  if (targetPlayerSelect.children.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.innerText = '無其他目標玩家 (單人/測試模式)';
    targetPlayerSelect.appendChild(opt);
  }
}

// ==========================================
// ASSET MANAGEMENT & TRADING
// ==========================================
function updateMarketTable() {
  marketTbody.innerHTML = '';
  
  for (const assetKey in ASSET_NAMES) {
    const name = ASSET_NAMES[assetKey];
    const price = localState.marketPrices[assetKey];
    const history = localState.marketHistory[assetKey] || [price];
    const myQty = localState.assets[assetKey] || 0;
    const myVal = myQty * price;

    // Calculate percentage change
    let pctText = '0%';
    let pctClass = 'flat';
    if (history.length > 1) {
      const prev = history[history.length - 2];
      const change = ((price - prev) / prev) * 100;
      const sign = change >= 0 ? '+' : '';
      pctText = `${sign}${Math.round(change)}%`;
      pctClass = change > 0 ? 'up' : (change < 0 ? 'down' : 'flat');
    }

    const tr = document.createElement('tr');
    tr.id = `asset-row-${assetKey}`;
    if (localState.selectedAssetKey === assetKey) {
      tr.className = 'selected-row';
    }

    // Row Click selects asset for drawing trend line chart
    tr.addEventListener('click', (e) => {
      // Don't change selected asset if clicked on input controls
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON' || e.target.closest('.trade-controls')) {
        return;
      }
      document.querySelectorAll('.market-table tbody tr').forEach(r => r.classList.remove('selected-row'));
      tr.classList.add('selected-row');
      localState.selectedAssetKey = assetKey;
      chartAssetName.innerText = name;
      drawPriceChart(assetKey);
    });

    const isFrozen = localState.frozenAssets.includes(assetKey);
    const freezeTag = isFrozen ? '<span class="text-danger" style="font-size:0.75rem;"> [❄️交易凍結]</span>' : '';

    tr.innerHTML = `
      <td>
        <div class="asset-meta">
          <span class="asset-lbl">${name} ${freezeTag}</span>
          <span class="asset-desc-lbl" title="${getAssetDescription(assetKey)}">${getAssetDescription(assetKey)}</span>
        </div>
      </td>
      <td><span class="price-lbl">${formatMoney(price)}</span></td>
      <td><span class="change-badge ${pctClass}">${pctText}</span></td>
      <td><span class="qty-lbl">${myQty}</span></td>
      <td><span class="qty-lbl">${formatMoney(myVal)}</span></td>
      <td>
        <div class="trade-controls">
          <button class="trade-btn btn-sell" onclick="adjustPendingTrade('${assetKey}', -100)" ${localState.locked || isFrozen ? 'disabled' : ''}>-100</button>
          <button class="trade-btn btn-sell" onclick="adjustPendingTrade('${assetKey}', -10)" ${localState.locked || isFrozen ? 'disabled' : ''}>-10</button>
          <button class="trade-btn btn-sell" onclick="adjustPendingTrade('${assetKey}', -1)" ${localState.locked || isFrozen ? 'disabled' : ''}>-1</button>
          <input type="number" id="trade-qty-${assetKey}" class="trade-qty-input" value="0" min="-${myQty}" max="999" onchange="inputPendingTrade('${assetKey}', this)" ${localState.locked || isFrozen ? 'disabled' : ''}>
          <button class="trade-btn btn-buy" onclick="adjustPendingTrade('${assetKey}', 1)" ${localState.locked || isFrozen ? 'disabled' : ''}>+1</button>
          <button class="trade-btn btn-buy" onclick="adjustPendingTrade('${assetKey}', 10)" ${localState.locked || isFrozen ? 'disabled' : ''}>+10</button>
          <button class="trade-btn btn-buy" onclick="adjustPendingTrade('${assetKey}', 100)" ${localState.locked || isFrozen ? 'disabled' : ''}>+100</button>
          <button class="trade-btn btn-max" id="btn-max-trade-${assetKey}" onclick="setMaxTrade('${assetKey}')" ${localState.locked || isFrozen ? 'disabled' : ''}>最大</button>
        </div>
      </td>
    `;
    marketTbody.appendChild(tr);
  }
}

function getAssetDescription(key) {
  const descs = {
    StockA: '高風險科技股，波動性極大。',
    StockB: '權值穩定股，穩健成長。',
    StockC: '公用事業避風港，波幅小且平穩。',
    Gold: '黃金期貨，金融危机時的避險首選。',
    Oil: '原油期貨，波動劇烈的全球工業命脈。',
    RealEstate: '實體房產，高單價、抗通膨，但怕泡沫崩盤。'
  };
  return descs[key] || '';
}

// Adjust transaction quantities locally
window.adjustPendingTrade = function(assetKey, delta) {
  const input = document.getElementById(`trade-qty-${assetKey}`);
  let currentVal = parseInt(input.value) || 0;
  let newVal = currentVal + delta;
  
  // Validate limits
  const maxSell = -(localState.assets[assetKey] || 0);
  if (newVal < maxSell) newVal = maxSell;

  // Set local state variables
  updateLocalPendingQty(assetKey, newVal);
};

window.inputPendingTrade = function(assetKey, inputEl) {
  let val = parseInt(inputEl.value) || 0;
  const maxSell = -(localState.assets[assetKey] || 0);
  if (val < maxSell) val = maxSell;
  
  updateLocalPendingQty(assetKey, val);
};

window.setMaxTrade = function(assetKey) {
  const price = localState.marketPrices[assetKey];
  const input = document.getElementById(`trade-qty-${assetKey}`);
  let currentVal = parseInt(input.value) || 0;

  if (currentVal >= 0) {
    // Calculate max buy based on remaining projected cash (excluding this asset's current buy)
    const currentAssetCost = currentVal * price;
    const currentProjectedCash = calculateProjectedCash(true) + currentAssetCost;
    const maxBuy = Math.floor(currentProjectedCash / price);
    updateLocalPendingQty(assetKey, maxBuy);
  } else {
    // Max sell is selling all assets we own
    const maxSell = -(localState.assets[assetKey] || 0);
    updateLocalPendingQty(assetKey, maxSell);
  }
};

function updateLocalPendingQty(assetKey, qty) {
  const input = document.getElementById(`trade-qty-${assetKey}`);
  
  if (qty >= 0) {
    localState.pendingBuy[assetKey] = qty;
    localState.pendingSell[assetKey] = 0;
  } else {
    localState.pendingBuy[assetKey] = 0;
    localState.pendingSell[assetKey] = -qty; // Store as positive quantity of sales
  }

  // Update input text and colors
  input.value = qty;
  if (qty > 0) {
    input.style.borderColor = 'var(--color-danger)';
    input.style.color = 'var(--color-danger)';
  } else if (qty < 0) {
    input.style.borderColor = 'var(--color-accent)';
    input.style.color = 'var(--color-accent)';
  } else {
    input.style.borderColor = 'rgba(255,255,255,0.1)';
    input.style.color = 'white';
  }

  // Double check cash validation. If cash is negative, adjust down buys to fit
  validateProjectedCashAndClamp();

  calculateProjectedSummary();
}

function calculateProjectedCash(excludeClamping = false) {
  let cost = 0;
  let income = 0;

  for (const key in ASSET_NAMES) {
    cost += localState.pendingBuy[key] * localState.marketPrices[key];
    income += localState.pendingSell[key] * localState.marketPrices[key];
  }

  return localState.cash - cost + income;
}

function validateProjectedCashAndClamp() {
  let projected = calculateProjectedCash();
  if (projected < 0) {
    // Need to scale down buys until projected cash >= 0
    showNotification('擬買入金額超過可用資金，系統已自動調整！', 'error');

    // Keep decreasing pending buys of assets (from most expensive or random)
    for (const key in ASSET_NAMES) {
      while (localState.pendingBuy[key] > 0 && calculateProjectedCash() < 0) {
        localState.pendingBuy[key]--;
        document.getElementById(`trade-qty-${key}`).value = localState.pendingBuy[key];
      }
    }
  }
}

function calculateProjectedSummary() {
  let buyCost = 0;
  let sellIncome = 0;

  for (const key in ASSET_NAMES) {
    buyCost += localState.pendingBuy[key] * localState.marketPrices[key];
    sellIncome += localState.pendingSell[key] * localState.marketPrices[key];
  }

  pendingBuyCostEl.innerText = `+$${buyCost.toLocaleString()}`;
  pendingSellIncomeEl.innerText = `+$${sellIncome.toLocaleString()}`;

  const proj = localState.cash - buyCost + sellIncome;
  projectedCashEl.innerText = formatMoney(proj);
}

// ==========================================
// CARDS & SHOP LOGIC
// ==========================================
// Tab Switching
tabShopBtn.addEventListener('click', () => {
  tabShopBtn.classList.add('active');
  tabInventoryBtn.classList.remove('active');
  cardsShopView.classList.add('active-content');
  cardsInventoryView.classList.remove('active-content');
});

tabInventoryBtn.addEventListener('click', () => {
  tabInventoryBtn.classList.add('active');
  tabShopBtn.classList.remove('active');
  cardsInventoryView.classList.add('active-content');
  cardsShopView.classList.remove('active-content');
});

function updateCardsShopUI() {
  cardsShopContainer.innerHTML = '';
  
  if (!localState.shopCards || localState.shopCards.length === 0) {
    cardsShopContainer.innerHTML = '<p class="panel-desc" style="text-align:center; padding: 20px;">本回合商店無商品。</p>';
    return;
  }
  
  localState.shopCards.forEach(cardType => {
    const card = CARD_DATA[cardType];
    if (!card) return;
    
    const shopCard = document.createElement('div');
    shopCard.className = 'shop-card-item';
    
    // Choose appropriate emoji representation
    const emojiMap = {
      hacker: '⚡', property_dump: '🏚️', tax_audit: '⚖️', rumor: '📢', pump: '🚀', freeze: '❄️', insider: '🔮', shield: '🛡️'
    };

    const isSoldOut = localState.boughtCardsThisTurn && localState.boughtCardsThisTurn.includes(cardType);
    const buyButtonHtml = isSoldOut 
      ? `<button class="btn btn-secondary btn-buy-card" style="opacity: 0.6;" disabled>已售出</button>`
      : `<button class="btn btn-primary btn-buy-card" onclick="buyCardAction('${cardType}')" ${localState.locked || localState.cash < card.cost ? 'disabled' : ''}>購買</button>`;

    shopCard.innerHTML = `
      <div class="card-icon">${emojiMap[cardType] || '🃏'}</div>
      <div class="card-info">
        <div class="card-title-row">
          <span class="card-title">${card.name}</span>
          <span class="card-price">${formatMoney(card.cost)}</span>
        </div>
        <p class="card-desc">${card.desc}</p>
      </div>
      ${buyButtonHtml}
    `;
    cardsShopContainer.appendChild(shopCard);
  });
}

window.buyCardAction = function(cardType) {
  if (localState.locked) return;
  socket.emit('buy_card', { roomCode: localState.roomCode, cardType });
};

// Sync after card is bought
socket.on('player_card_bought', ({ cash, cards, shieldCount, netWorth, boughtCardsThisTurn }) => {
  showNotification('購買成功！卡牌已存入卡包。', 'success');
  localState.cash = cash;
  localState.cards = cards;
  localState.shieldCount = shieldCount;
  localState.netWorth = netWorth;
  if (boughtCardsThisTurn) {
    localState.boughtCardsThisTurn = boughtCardsThisTurn;
  }
  
  // Refresh UI displays
  myCashEl.innerText = formatMoney(localState.cash);
  myNetWorthEl.innerText = formatMoney(localState.netWorth);
  myShieldsEl.innerText = `🛡️ ${localState.shieldCount}`;
  
  updateInventoryUI();
  updateCardsShopUI();
  calculateProjectedSummary();
});

// Update local inventory list
function updateInventoryUI() {
  inventoryContainer.innerHTML = '';
  let countTotal = 0;
  
  const emojiMap = {
    hacker: '⚡', property_dump: '🏚️', tax_audit: '⚖️', rumor: '📢', pump: '🚀', freeze: '❄️', insider: '🔮', shield: '🛡️'
  };

  for (const cardType in localState.cards) {
    const qty = localState.cards[cardType];
    if (qty > 0) {
      countTotal += qty;
      const card = CARD_DATA[cardType];
      
      const div = document.createElement('div');
      div.className = 'inventory-card-item';
      if (selectedInventoryCardType === cardType) {
        div.classList.add('selected-card');
      }

      div.innerHTML = `
        <div class="card-icon">${emojiMap[cardType] || '🃏'}</div>
        <div class="card-info" style="flex:1;">
          <span class="card-title">${card.name}</span>
        </div>
        <span class="inv-qty">x${qty}</span>
      `;

      div.addEventListener('click', () => {
        selectCardForPlaying(cardType);
      });

      inventoryContainer.appendChild(div);
    }
  }

  inventoryCountBadge.innerText = countTotal;

  if (countTotal === 0) {
    inventoryContainer.innerHTML = '<p class="panel-desc" style="text-align:center; padding: 20px;">您的卡包目前是空的。</p>';
    clearCardPlayControls();
  }
}

// Select card from inventory to play
function selectCardForPlaying(cardType) {
  selectedInventoryCardType = cardType;
  
  // Highlight card in list
  document.querySelectorAll('.inventory-card-item').forEach(el => el.classList.remove('selected-card'));
  updateInventoryUI(); // will apply highlight class

  const card = CARD_DATA[cardType];
  selectedSecCardName.innerText = card.name;
  selectedSecCardDesc.innerText = card.desc;

  // Enable button
  btnPlayCard.disabled = false;

  // Handle target controls visibility
  if (card.requiresTargetPlayer) {
    targetPlayerControl.classList.remove('hidden');
  } else {
    targetPlayerControl.classList.add('hidden');
  }

  if (card.requiresTargetAsset) {
    targetAssetControl.classList.remove('hidden');
  } else {
    targetAssetControl.classList.add('hidden');
  }

  insiderResultBox.classList.add('hidden');
}

function clearCardPlayControls() {
  selectedInventoryCardType = null;
  selectedSecCardName.innerText = '請選擇一張卡牌';
  selectedSecCardDesc.innerText = '-';
  targetPlayerControl.classList.add('hidden');
  targetAssetControl.classList.add('hidden');
  btnPlayCard.disabled = true;
  insiderResultBox.classList.add('hidden');
}

// Trigger playing card locally (Queued for turn locking)
btnPlayCard.addEventListener('click', () => {
  if (!selectedInventoryCardType || localState.locked) return;

  const cardType = selectedInventoryCardType;
  const cardInfo = CARD_DATA[cardType];

  // Specific: insider info card executes instantly, not waiting for turn lock
  if (cardType === 'insider') {
    socket.emit('use_insider_card', { roomCode: localState.roomCode });
    return;
  }

  const targetPlayerId = targetPlayerControl.classList.contains('hidden') ? null : targetPlayerSelect.value;
  const targetAsset = targetAssetControl.classList.contains('hidden') ? null : targetAssetSelect.value;

  // Add card instruction to local queued actions
  localState.queuedCards.push({
    cardType,
    targetPlayerId,
    targetAsset
  });

  // Deduct from temporary inventory view
  localState.cards[cardType]--;
  
  showNotification(`已排定使用【${cardInfo.name}】！將在回合結束時執行。`, 'success');
  
  // Reset card selection panel
  clearCardPlayControls();
  updateInventoryUI();

  // Log queued card in logs
  const targetName = targetPlayerId ? targetPlayerSelect.options[targetPlayerSelect.selectedIndex].text : '';
  const assetName = targetAsset ? ASSET_NAMES[targetAsset].split(' ')[0] : '';
  
  const logDiv = document.createElement('div');
  logDiv.className = 'log-item card';
  let queueMsg = `📝 已排定在回合結束對 `;
  if (targetPlayerId) queueMsg += `${targetName} `;
  if (targetAsset) queueMsg += `${assetName} `;
  queueMsg += `使用【${cardInfo.name}】。`;
  
  logDiv.innerText = queueMsg;
  logsContainer.appendChild(logDiv);
  logsContainer.scrollTop = logsContainer.scrollHeight;
});

// Insider Info Server Callback
socket.on('insider_info_revealed', ({ cards, nextEvent }) => {
  localState.cards = cards;
  updateInventoryUI();
  
  insiderResultBox.classList.remove('hidden');
  insiderText.innerText = `${nextEvent.name} —— ${nextEvent.desc}`;
  showNotification('成功發動內線交易卡！', 'success');
});

// ==========================================
// LOCK & RESET TURN DECISONS
// ==========================================
btnResetActions.addEventListener('click', () => {
  if (localState.locked) return;

  // Reset inputs
  for (const key in ASSET_NAMES) {
    localState.pendingBuy[key] = 0;
    localState.pendingSell[key] = 0;
    const input = document.getElementById(`trade-qty-${key}`);
    if (input) {
      input.value = 0;
      input.style.borderColor = 'rgba(255,255,255,0.1)';
      input.style.color = 'white';
    }
  }

  // Restore queued cards to inventory
  localState.queuedCards.forEach(play => {
    localState.cards[play.cardType]++;
  });
  localState.queuedCards = [];

  clearCardPlayControls();
  updateInventoryUI();
  calculateProjectedSummary();
  showNotification('所有決策已重設！', 'info');
});

btnLockTurn.addEventListener('click', () => {
  if (localState.locked) return;

  // Validate cash limit before lock
  validateProjectedCashAndClamp();

  const buyActions = { ...localState.pendingBuy };
  const sellActions = { ...localState.pendingSell };
  const cardsPlayed = [...localState.queuedCards];

  socket.emit('lock_turn', {
    roomCode: localState.roomCode,
    buyActions,
    sellActions,
    cardsPlayed
  });
});

// Acknowledge lock
socket.on('turn_locked', ({ cards, locked }) => {
  localState.locked = locked;
  localState.cards = cards;
  
  // Disable inputs and buttons
  disableTradingInputs(true);
  btnResetActions.disabled = true;
  btnLockTurn.classList.add('hidden');
  lockedMsg.classList.remove('hidden');
  
  showNotification('決策已鎖定，等待其他玩家中...', 'success');
});

function disableTradingInputs(disabled) {
  document.querySelectorAll('.trade-qty-input').forEach(input => input.disabled = disabled);
  document.querySelectorAll('.trade-btn').forEach(btn => btn.disabled = disabled);
  document.querySelectorAll('.btn-trade-action').forEach(btn => btn.disabled = disabled);
  document.querySelectorAll('.btn-buy-card').forEach(btn => btn.disabled = disabled);
  btnPlayCard.disabled = disabled || (selectedInventoryCardType === null);
}

// ==========================================
// PLAYER ASSETS MODAL
// ==========================================
const playerAssetsModal = document.getElementById('player-assets-modal');
const modalPlayerName = document.getElementById('modal-player-name');
const modalPlayerNetworth = document.getElementById('modal-player-networth');
const modalPlayerCash = document.getElementById('modal-player-cash');
const modalAssetsTbody = document.getElementById('modal-assets-tbody');
const modalAttackButtons = document.getElementById('modal-attack-buttons');
const btnCloseAssetsModal = document.getElementById('btn-close-assets-modal');

btnCloseAssetsModal.addEventListener('click', closeAssetsModal);
playerAssetsModal.addEventListener('click', (e) => {
  if (e.target === playerAssetsModal) {
    closeAssetsModal();
  }
});

function closeAssetsModal() {
  playerAssetsModal.classList.add('hidden');
}

function showPlayerAssetsModal(targetPlayerId) {
  const targetPlayer = localState.activePlayers.find(p => p.id === targetPlayerId);
  if (!targetPlayer) return;

  modalPlayerName.innerText = targetPlayer.name;
  modalPlayerNetworth.innerText = `總淨資產: ${formatMoney(targetPlayer.netWorth)}`;

  // Populate assets table with percentages (allocation)
  modalAssetsTbody.innerHTML = '';
  const total = targetPlayer.netWorth || 1; // prevent division by zero

  // 1. Cash allocation
  const cashPct = Math.max(0, Math.min(100, Math.round((targetPlayer.cash / total) * 100)));
  const cashTr = document.createElement('tr');
  cashTr.innerHTML = `
    <td><strong>💵 現金與定存</strong></td>
    <td class="text-accent" style="font-weight:700;">${cashPct}%</td>
    <td>
      <div style="background: rgba(255,255,255,0.08); width: 100px; height: 8px; border-radius: 4px; overflow: hidden; display: inline-block; vertical-align: middle;">
        <div style="background: #10b981; width: ${cashPct}%; height: 100%;"></div>
      </div>
    </td>
  `;
  modalAssetsTbody.appendChild(cashTr);

  // 2. Speculative Assets allocation
  const colorsMap = {
    StockA: '#38bdf8', // light blue
    StockB: '#818cf8', // indigo
    StockC: '#34d399', // emerald
    Gold: '#fbbf24',   // amber
    Oil: '#f87171',    // red
    RealEstate: '#c084fc' // purple
  };

  for (const assetKey in ASSET_NAMES) {
    const qty = targetPlayer.assets[assetKey] || 0;
    const price = localState.marketPrices[assetKey] || 0;
    const value = qty * price;
    const pct = Math.max(0, Math.min(100, Math.round((value / total) * 100)));
    const color = colorsMap[assetKey] || '#a3a3a3';

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${ASSET_NAMES[assetKey]}</td>
      <td class="text-accent" style="font-weight:700;">${pct}%</td>
      <td>
        <div style="background: rgba(255,255,255,0.08); width: 100px; height: 8px; border-radius: 4px; overflow: hidden; display: inline-block; vertical-align: middle;">
          <div style="background: ${color}; width: ${pct}%; height: 100%;"></div>
        </div>
      </td>
    `;
    modalAssetsTbody.appendChild(tr);
  }

  // Populate attack buttons based on localState.cards
  modalAttackButtons.innerHTML = '';
  
  const attackCards = [
    { type: 'hacker', name: '駭客入侵卡', emoji: '⚡', costMsg: '竊取對手10%現金' },
    { type: 'tax_audit', name: '查稅申報卡', emoji: '⚖️', costMsg: '課徵對手總資產5%稅金' },
    { type: 'freeze', name: '交易凍結卡', emoji: '❄️', costMsg: '凍結下一輪資產交易' }
  ];

  let hasAttackCards = false;

  attackCards.forEach(c => {
    const qty = localState.cards[c.type] || 0;
    if (qty > 0) {
      hasAttackCards = true;
      const btn = document.createElement('button');
      btn.className = 'btn-attack';
      btn.disabled = localState.locked;
      btn.innerHTML = `
        <span>${c.emoji} 發動【${c.name}】 (持有: ${qty})</span>
        <span class="card-cost">${c.costMsg}</span>
      `;
      btn.addEventListener('click', () => {
        closeAssetsModal();
        selectCardForPlaying(c.type);
        // Switch tab to Card Inventory
        tabInventoryBtn.click();
        
        // Auto select this player in the target selector
        targetPlayerSelect.value = targetPlayerId;
        // Trigger select change logic if any
        targetPlayerSelect.dispatchEvent(new Event('change'));
      });
      modalAttackButtons.appendChild(btn);
    }
  });

  if (!hasAttackCards) {
    const tip = document.createElement('div');
    tip.className = 'no-attack-cards-tip';
    tip.innerHTML = `
      <span>您目前沒有可用於攻擊此玩家的卡牌（駭客卡、查稅卡或凍結卡）。</span>
      <button id="modal-btn-go-shop" class="btn btn-secondary btn-sm" style="margin-top: 4px;">前往卡牌商店購買</button>
    `;
    modalAttackButtons.appendChild(tip);
    
    document.getElementById('modal-btn-go-shop').addEventListener('click', () => {
      closeAssetsModal();
      tabShopBtn.click();
    });
  }

  playerAssetsModal.classList.remove('hidden');
}

// ==========================================
// ROUND RESOLUTION
// ==========================================
socket.on('round_start', ({ round, market, events, players, self, logs }) => {
  localState.round = round;
  localState.marketPrices = market.prices;
  localState.marketHistory = market.history;
  localState.locked = false;
  localState.queuedCards = [];

  if (self) localState.selfId = self.id;
  if (self) {
    updateLocalPlayerState(self);
  }

  // Reset controls
  disableTradingInputs(false);
  btnResetActions.disabled = false;
  btnLockTurn.classList.remove('hidden');
  lockedMsg.classList.add('hidden');
  
  // Clean trade input forms
  for (const key in ASSET_NAMES) {
    localState.pendingBuy[key] = 0;
    localState.pendingSell[key] = 0;
    const input = document.getElementById(`trade-qty-${key}`);
    if (input) {
      input.value = 0;
      input.style.borderColor = 'rgba(255,255,255,0.1)';
      input.style.color = 'white';
    }
  }

  // Update layout components
  updateGlobalSettingsUI(events);
  updateLeaderboard(players);
  updateMarketTable();
  drawPriceChart(localState.selectedAssetKey);
  updateCardsShopUI();
  updateInventoryUI();
  updateTargetSelectors(players);
  calculateProjectedSummary();

  // Print round resolution logs
  logsContainer.innerHTML = '';
  logs.forEach(logLine => {
    const logDiv = document.createElement('div');
    
    // Choose log text styling class
    logDiv.className = 'log-item';
    if (logLine.includes('==== 第')) logDiv.classList.add('system');
    else if (logLine.includes('[交易]')) logDiv.classList.add('trade');
    else if (logLine.includes('[卡牌]') || logLine.includes('[駭客]') || logLine.includes('[查稅]') || logLine.includes('[凍結]')) logDiv.classList.add('card');
    else if (logLine.includes('[行情]')) logDiv.classList.add('event');
    else if (logLine.includes('[利息]')) logDiv.classList.add('success');
    else if (logLine.includes('[護盾]')) logDiv.classList.add('success');
    
    logDiv.innerText = logLine;
    logsContainer.appendChild(logDiv);
  });
  logsContainer.scrollTop = logsContainer.scrollHeight;

  showNotification(`新回合開始！第 ${round} 回合`, 'info');
});

// ==========================================
// PRICE TREND LINE CHART (CANVAS DRAW)
// ==========================================
function drawPriceChart(assetKey) {
  const history = localState.marketHistory[assetKey] || [];
  if (history.length === 0) return;

  const width = priceCanvas.clientWidth;
  const height = priceCanvas.clientHeight;
  
  // Adjust canvas buffer size to prevent pixelation
  priceCanvas.width = width;
  priceCanvas.height = height;

  const ctx = priceChartCtx;
  ctx.clearRect(0, 0, width, height);

  const paddingLeft = 60;
  const paddingRight = 20;
  const paddingTop = 25;
  const paddingBottom = 30;

  const chartWidth = width - paddingLeft - paddingRight;
  const chartHeight = height - paddingTop - paddingBottom;

  // Find min and max value for vertical scaling
  let minVal = Math.min(...history);
  let maxVal = Math.max(...history);

  // Pad min and max values to keep lines centered
  const range = maxVal - minVal;
  if (range === 0) {
    minVal = Math.max(0, minVal - 20);
    maxVal = maxVal + 20;
  } else {
    minVal = Math.max(0, minVal - range * 0.15);
    maxVal = maxVal + range * 0.15;
  }

  const pointCount = history.length;
  const stepX = pointCount > 1 ? chartWidth / (pointCount - 1) : chartWidth;

  // Helper: map coordinate values
  const getX = (index) => paddingLeft + index * stepX;
  const getY = (val) => paddingTop + chartHeight - ((val - minVal) / (maxVal - minVal)) * chartHeight;

  // 1. Draw horizontal reference grid lines and labels
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
  ctx.lineWidth = 1;
  ctx.fillStyle = 'var(--text-muted)';
  ctx.font = '10px JetBrains Mono';
  ctx.textAlign = 'right';

  const gridLineCount = 4;
  for (let i = 0; i <= gridLineCount; i++) {
    const val = minVal + (i / gridLineCount) * (maxVal - minVal);
    const y = getY(val);
    
    // Draw horizontal grid line
    ctx.beginPath();
    ctx.moveTo(paddingLeft, y);
    ctx.lineTo(width - paddingRight, y);
    ctx.stroke();

    // Draw grid label text
    ctx.fillText(formatMoney(val), paddingLeft - 10, y + 4);
  }

  // 2. Draw line connector
  ctx.strokeStyle = 'var(--color-primary)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(getX(0), getY(history[0]));

  for (let i = 1; i < pointCount; i++) {
    ctx.lineTo(getX(i), getY(history[i]));
  }
  ctx.stroke();

  // 3. Draw gradient area underneath the line
  const areaGrd = ctx.createLinearGradient(0, paddingTop, 0, paddingTop + chartHeight);
  areaGrd.addColorStop(0, 'rgba(59, 130, 246, 0.25)');
  areaGrd.addColorStop(1, 'rgba(59, 130, 246, 0.00)');

  ctx.fillStyle = areaGrd;
  ctx.beginPath();
  ctx.moveTo(getX(0), paddingTop + chartHeight);
  ctx.lineTo(getX(0), getY(history[0]));
  for (let i = 1; i < pointCount; i++) {
    ctx.lineTo(getX(i), getY(history[i]));
  }
  ctx.lineTo(getX(pointCount - 1), paddingTop + chartHeight);
  ctx.closePath();
  ctx.fill();

  // 4. Draw circular dot nodes
  ctx.fillStyle = 'var(--text-main)';
  ctx.strokeStyle = 'var(--color-primary)';
  ctx.lineWidth = 2;

  for (let i = 0; i < pointCount; i++) {
    const cx = getX(i);
    const cy = getY(history[i]);

    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }

  // 5. Draw bottom round labels
  ctx.fillStyle = 'var(--text-muted)';
  ctx.textAlign = 'center';
  ctx.font = '10px Outfit';
  
  // Decide spacing for x-axis labels to prevent overlap if history is long
  const labelInterval = pointCount > 10 ? Math.ceil(pointCount / 5) : 1;

  for (let i = 0; i < pointCount; i += labelInterval) {
    const cx = getX(i);
    ctx.fillText(`回合 ${i + 1}`, cx, paddingTop + chartHeight + 20);
  }
}

// Redraw chart on resize
window.addEventListener('resize', () => {
  if (!gameScreen.classList.contains('hidden')) {
    drawPriceChart(localState.selectedAssetKey);
  }
});

// ==========================================
// GAME OVER VIEW
// ==========================================
socket.on('game_over', ({ round, winners, finalPlayers, logs }) => {
  gameScreen.classList.add('hidden');
  gameoverScreen.classList.remove('hidden');

  // Winner list
  winnerListEl.innerText = winners.map(w => w.name).join(' & ');

  // Setup scoreboard table
  finalRankingsTbody.innerHTML = '';
  finalPlayers.sort((a,b) => b.netWorth - a.netWorth).forEach((p, idx) => {
    const tr = document.createElement('tr');
    
    // Calculate principal asset holdings to describe their profile
    let maxAssetKey = 'Cash';
    let maxAssetVal = p.cash;
    for (const key in p.assets) {
      const val = p.assets[key] * localState.marketPrices[key];
      if (val > maxAssetVal) {
        maxAssetVal = val;
        maxAssetKey = key;
      }
    }
    
    let profile = '現金守財奴';
    if (maxAssetKey !== 'Cash') {
      const simplifiedNames = {
        StockA: '科技投機客', StockB: '穩健投資人', StockC: '防守公用派', Gold: '避險黃金迷', Oil: '原油冒險家', RealEstate: '大地主'
      };
      profile = simplifiedNames[maxAssetKey] || maxAssetKey;
    }

    // Build cells with innerText so player names can never inject HTML.
    const cells = [
      String(idx + 1),
      p.name,
      formatMoney(p.netWorth),
      formatMoney(p.cash),
      profile
    ];
    cells.forEach((text, cellIdx) => {
      const td = document.createElement('td');
      if (cellIdx === 1) {
        const strong = document.createElement('strong');
        strong.innerText = text;
        td.appendChild(strong);
      } else if (cellIdx === 2) {
        const span = document.createElement('span');
        span.className = 'text-accent';
        span.innerText = text;
        td.appendChild(span);
      } else if (cellIdx === 4) {
        const span = document.createElement('span');
        span.className = 'my-badge';
        span.style.cssText = 'background:rgba(255,255,255,0.05); color:white; border-color:transparent;';
        span.innerText = text;
        td.appendChild(span);
      } else {
        td.innerText = text;
      }
      tr.appendChild(td);
    });
    finalRankingsTbody.appendChild(tr);
  });

  // Export full game logs
  gameoverLogsContainer.innerHTML = '';
  logs.forEach(roundLogs => {
    roundLogs.forEach(line => {
      const logDiv = document.createElement('div');
      logDiv.className = 'log-item';
      if (line.includes('==== 第')) logDiv.classList.add('system');
      else if (line.includes('[交易]')) logDiv.classList.add('trade');
      else if (line.includes('[卡牌]')) logDiv.classList.add('card');
      else if (line.includes('[行情]')) logDiv.classList.add('event');
      else if (line.includes('[利息]')) logDiv.classList.add('success');
      
      logDiv.innerText = line;
      gameoverLogsContainer.appendChild(logDiv);
    });
  });

  showNotification('遊戲結束！', 'info');
});

// ==========================================
// FULLSCREEN ZOOM TOGGLES FOR PANELS
// ==========================================
const btnToggleMarketZoom = document.getElementById('btn-toggle-market-zoom');
const btnToggleChartZoom = document.getElementById('btn-toggle-chart-zoom');
const marketBoardPanel = document.getElementById('market-board-panel');
const chartContainerPanel = document.getElementById('chart-container-panel');

btnToggleMarketZoom.addEventListener('click', () => {
  const isMaximized = marketBoardPanel.classList.toggle('maximized');
  
  if (isMaximized) {
    chartContainerPanel.classList.add('hidden');
    btnToggleMarketZoom.innerText = '🗗 還原看板';
    showNotification('已放大行情看板！', 'info');
  } else {
    chartContainerPanel.classList.remove('hidden');
    btnToggleMarketZoom.innerText = '🗖 放大看板';
  }
  
  // Redraw chart in case the size change affects visual calculations
  setTimeout(() => {
    drawPriceChart(localState.selectedAssetKey);
  }, 50);
});

btnToggleChartZoom.addEventListener('click', () => {
  const isMaximized = chartContainerPanel.classList.toggle('maximized');
  
  if (isMaximized) {
    marketBoardPanel.classList.add('hidden');
    btnToggleChartZoom.innerText = '🗗 還原走勢';
    showNotification('已放大走勢圖分析！', 'info');
  } else {
    marketBoardPanel.classList.remove('hidden');
    btnToggleChartZoom.innerText = '🗖 放大走勢';
  }
  
  // Redraw chart in expanded area
  setTimeout(() => {
    drawPriceChart(localState.selectedAssetKey);
  }, 50);
});

btnReturnLobby.addEventListener('click', () => {
  clearSession();
  window.location.reload();
});
