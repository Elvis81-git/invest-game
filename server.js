const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
// Same-origin only: the client is served from this server.
const io = new Server(server);

const PORT = process.env.PORT || 3000;

// Serve static files from 'public' directory
app.use(express.static(path.join(__dirname, 'public')));

// Game Constants
const STARTING_CASH = 100000; // Starting cash: $100,000
const BASE_INTEREST = 0.015;  // Cash interest: 1.5% per round

const ASSETS = {
  StockA: { name: '科技巨頭 (Stock A)', type: 'stock', basePrice: 100, description: '高風險高報酬，受科技突破與疫情影響大。' },
  StockB: { name: '藍籌權值 (Stock B)', type: 'stock', basePrice: 200, description: '穩健成長，波動溫和。' },
  StockC: { name: '民生公用 (Stock C)', type: 'stock', basePrice: 50, description: '低風險低報酬，景氣蕭條時的避風港。' },
  Gold: { name: '避險黃金 (Gold)', type: 'futures', basePrice: 300, description: '避險資產，在金融海嘯或通膨時上漲。' },
  Oil: { name: '原油期貨 (Oil)', type: 'futures', basePrice: 150, description: '景氣循環商品，受疫情與石油危機波動大。' },
  RealEstate: { name: '精華地段房產 (Real Estate)', type: 'property', basePrice: 500, description: '高門檻，能抗通膨，但易受房市崩盤影響。' }
};

const CARDS = {
  hacker: { name: '駭客入侵卡', cost: 10000, description: '竊取目標玩家 10% 的現金（可被保險護盾阻擋）。' },
  property_dump: { name: '低價房產拋售卡', cost: 5000, description: '使下一回合房地產價格下跌 25%（打擊房產持有者）。' },
  tax_audit: { name: '查稅申報卡', cost: 8000, description: '強制目標玩家支付其總資產（不含現金）的 5% 作為稅金。' },
  rumor: { name: '謠言卡', cost: 4000, description: '使指定股票在下一回合價格大跌 25%。' },
  pump: { name: '拉抬股價卡', cost: 6000, description: '使指定股票在下一回合價格上漲 20%。' },
  freeze: { name: '交易凍結卡', cost: 7000, description: '凍結目標玩家，使其下一回合無法買賣指定資產。' },
  insider: { name: '內線交易卡', cost: 3000, description: '提前得知下一回合即將發生的隨機事件（65%機率準確，35%機率獲得假消息或相反情報）。' },
  shield: { name: '保險護盾卡', cost: 5000, description: '獲得一個護盾，可自動抵擋一次惡意攻擊，或免除一次負面事件的資產損失。' }
};

const EVENTS = {
  normal_market: { name: '正常市場狀態', desc: '市場無重大變故，價格隨交易與常態波動調整。' },
  financial_crisis: { name: '金融海嘯', desc: '股市崩盤（-45%）、房產大跌（-35%），黃金避風港暴漲（+40%），定存利息減半。' },
  pandemic: { name: '全球疫情爆發', desc: '科技股暴漲（+45%）、民生股下跌（-15%），石油期貨崩盤（-40%），房產下跌（-15%）。' },
  housing_boom: { name: '房地產狂飆', desc: '資金湧入房市，房產價格暴漲（+40%），股市資金失血輕微下跌（-10%）。' },
  housing_crash: { name: '房市泡沫破裂', desc: '房地產大跌（-40%），黃金小幅上漲（+15%）。' },
  oil_crisis: { name: '中東石油危機', desc: '原油期貨價格飆漲（+60%），股市因通膨隱憂全面下跌（-15%）。' },
  tech_breakthrough: { name: '人工智慧重大突破', desc: '科技巨頭股暴漲（+50%），藍籌股上漲（+15%），原油因新能源預期下跌（-10%）。' },
  inflation_surge: { name: '惡性通貨膨脹', desc: '現金定存利率降為 0%，黃金上漲（+30%），房產上漲（+20%），股市劇烈震盪。' }
};

// Rooms storage
const rooms = new Map();
const RECONNECT_GRACE_MS = 2 * 60 * 1000;
const MAX_LOG_ROUNDS = 50;
const rateBuckets = new Map(); // ip -> timestamps (create/join)

function rateLimited(socket) {
  const ip = socket.handshake.address || socket.id;
  const now = Date.now();
  const arr = (rateBuckets.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now);
  rateBuckets.set(ip, arr);
  return arr.length > 20; // 20 create/join attempts per minute per IP
}

function sanitizeName(name, fallback) {
  const n = typeof name === 'string' ? name.trim().slice(0, 16) : '';
  return n || fallback;
}

function clampInt(v, min, max, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.round(n)));
}

// Public view: cash/assets are intentionally public (sniping leaders is a
// designed mechanic). Cards/shop are private and never included here.
function publicPlayer(p) {
  return {
    id: p.id, name: p.name, isHost: p.isHost, connected: !!p.socketId,
    cash: p.cash, assets: p.assets, shieldCount: p.shieldCount,
    frozenAssets: p.frozenAssets, netWorth: p.netWorth, locked: p.locked
  };
}
function privatePlayer(p) {
  return {
    ...publicPlayer(p), cards: p.cards, shopCards: p.shopCards,
    boughtCardsThisTurn: p.boughtCardsThisTurn
  };
}
function publicPlayers(room) { return Object.values(room.players).map(publicPlayer); }
function findPlayerBySocket(room, socketId) {
  return Object.values(room.players).find(p => p.socketId === socketId) || null;
}
function makePlayer(socket, name, isHost) {
  return {
    id: crypto.randomBytes(6).toString('hex'),       // public id (safe to share)
    token: crypto.randomBytes(24).toString('hex'),   // secret reconnect token
    socketId: socket.id,
    disconnectTimer: null,
    name, isHost,
    cash: STARTING_CASH,
    assets: { StockA: 0, StockB: 0, StockC: 0, Gold: 0, Oil: 0, RealEstate: 0 },
    cards: { hacker: 0, property_dump: 0, tax_audit: 0, rumor: 0, pump: 0, freeze: 0, insider: 0, shield: 0 },
    shieldCount: 0, frozenAssets: [], netWorth: STARTING_CASH, locked: false,
    shopCards: drawShopCards(), boughtCardsThisTurn: [],
    turnActions: {
      buy: { StockA: 0, StockB: 0, StockC: 0, Gold: 0, Oil: 0, RealEstate: 0 },
      sell: { StockA: 0, StockB: 0, StockC: 0, Gold: 0, Oil: 0, RealEstate: 0 },
      cardsPlayed: []
    }
  };
}
// Send an event to every connected player with a personalized payload.
function emitPersonalized(room, event, build) {
  for (const p of Object.values(room.players)) {
    if (p.socketId) io.to(p.socketId).emit(event, build(p));
  }
}
function emitLeaderboard(roomCode, room) {
  io.to(roomCode).emit('leaderboard_updated', { players: publicPlayers(room) });
}
function emitLobbyPlayers(roomCode, room) {
  io.to(roomCode).emit('room_players_updated', {
    players: Object.values(room.players).map(p => ({
      name: p.name, id: p.id, isHost: p.isHost, connected: !!p.socketId
    }))
  });
}

// Helper: Create Room Object
function createRoom(roomCode, settings = {}) {
  return {
    code: roomCode,
    status: 'lobby',
    settings: {
      targetNetWorth: clampInt(settings.targetNetWorth, 150000, 100000000, 1000000),
      maxRounds: clampInt(settings.maxRounds, 1, 50, 15),
      turnDuration: clampInt(settings.turnDuration, 10, 300, 45),
    },
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    gameOverAt: null,
    round: 0,
    players: {},
    market: {
      prices: {
        StockA: 100,
        StockB: 200,
        StockC: 50,
        Gold: 300,
        Oil: 150,
        RealEstate: 500
      },
      history: {
        StockA: [100],
        StockB: [200],
        StockC: [50],
        Gold: [300],
        Oil: [150],
        RealEstate: [500]
      }
    },
    events: {
      active: 'normal_market',
      next: 'normal_market'
    },
    logs: [],
    turnTimer: null,
    timeRemaining: 0
  };
}

// Helper: Generate unique Room Code
function generateRoomCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  // Check collision
  if (rooms.has(code)) return generateRoomCode();
  return code;
}

// Helper: Draw random event (excluding current event if possible)
function drawRandomEvent(currentEvent) {
  const eventKeys = Object.keys(EVENTS);
  let filtered = eventKeys.filter(k => k !== 'normal_market');
  // 30% chance of returning to normal market
  if (Math.random() < 0.3 || currentEvent !== 'normal_market') {
    filtered.push('normal_market');
  }
  
  // Pick one
  const next = filtered[Math.floor(Math.random() * filtered.length)];
  return next;
}

// Helper: Draw 3 random cards for the shop
function drawShopCards() {
  const cardKeys = Object.keys(CARDS);
  const drawn = [];
  while (drawn.length < 3) {
    const key = cardKeys[Math.floor(Math.random() * cardKeys.length)];
    if (!drawn.includes(key)) {
      drawn.push(key);
    }
  }
  return drawn;
}

// Helper: Calculate Player's Net Worth
function calculateNetWorth(player, prices) {
  let assetValue = 0;
  for (const assetKey in player.assets) {
    assetValue += player.assets[assetKey] * prices[assetKey];
  }
  return Math.round(player.cash + assetValue);
}

// Set up Room Timers
function startTurnTimer(roomCode) {
  const room = rooms.get(roomCode);
  if (!room || room.status !== 'playing') return;

  if (room.turnTimer) clearInterval(room.turnTimer);

  room.timeRemaining = room.settings.turnDuration;
  io.to(roomCode).emit('timer_update', { timeRemaining: room.timeRemaining });

  room.turnTimer = setInterval(() => {
    room.timeRemaining--;
    io.to(roomCode).emit('timer_update', { timeRemaining: room.timeRemaining });

    if (room.timeRemaining <= 0) {
      clearInterval(room.turnTimer);
      resolveTurn(roomCode);
    }
  }, 1000);
}

// Resolve Turn Logic
function resolveTurn(roomCode) {
  const room = rooms.get(roomCode);
  if (!room || room.status !== 'playing') return;

  if (room.turnTimer) clearInterval(room.turnTimer);

  const currentPrices = { ...room.market.prices };
  const nextPrices = { ...currentPrices };
  const event = room.events.active;
  
  let roundLogs = [];
  roundLogs.push(`==== 第 ${room.round} 回合結算紀錄 (事件: ${EVENTS[event].name}) ====`);

  // 1. Process Trading Actions
  const totalBought = { StockA: 0, StockB: 0, StockC: 0, Gold: 0, Oil: 0, RealEstate: 0 };
  const totalSold = { StockA: 0, StockB: 0, StockC: 0, Gold: 0, Oil: 0, RealEstate: 0 };
  const activeTraders = { StockA: 0, StockB: 0, StockC: 0, Gold: 0, Oil: 0, RealEstate: 0 };

  // Collect net trades & complete transactions at CURRENT prices
  for (const playerId in room.players) {
    const player = room.players[playerId];
    if (player.locked) {
      for (const assetKey in ASSETS) {
        const buyQty = player.turnActions.buy[assetKey] || 0;
        const sellQty = player.turnActions.sell[assetKey] || 0;

        // Perform validation
        let validatedBuy = buyQty;
        let validatedSell = sellQty;

        // Check if frozen
        if (player.frozenAssets.includes(assetKey)) {
          validatedBuy = 0;
          validatedSell = 0;
          if (buyQty > 0 || sellQty > 0) {
            roundLogs.push(`🚫 [交易凍結] ${player.name} 本回合被凍結交易 ${ASSETS[assetKey].name}。`);
          }
        }

        // Apply Sell
        if (validatedSell > player.assets[assetKey]) {
          validatedSell = player.assets[assetKey];
        }
        if (validatedSell > 0) {
          player.assets[assetKey] -= validatedSell;
          player.cash += validatedSell * currentPrices[assetKey];
          totalSold[assetKey] += validatedSell;
          activeTraders[assetKey]++;
        }

        // Apply Buy
        const cost = validatedBuy * currentPrices[assetKey];
        if (cost > player.cash) {
          // Limit buy quantity to affordable amount
          validatedBuy = Math.floor(player.cash / currentPrices[assetKey]);
        }
        if (validatedBuy > 0) {
          player.assets[assetKey] += validatedBuy;
          player.cash -= validatedBuy * currentPrices[assetKey];
          totalBought[assetKey] += validatedBuy;
          activeTraders[assetKey]++;
        }

        if (validatedBuy > 0 || validatedSell > 0) {
          roundLogs.push(`💼 [交易] ${player.name} 買入 ${validatedBuy} 單位 / 賣出 ${validatedSell} 單位 ${ASSETS[assetKey].name}`);
        }
      }
    }
  }

  // 2. Resolve Card Actions
  const activeCards = [];
  for (const playerId in room.players) {
    const player = room.players[playerId];
    if (player.locked && player.turnActions.cardsPlayed.length > 0) {
      player.turnActions.cardsPlayed.forEach(cardPlay => {
        activeCards.push({
          sourceId: playerId,
          sourceName: player.name,
          ...cardPlay
        });
      });
    }
  }

  // Temporary price adjustments from cards
  const priceMultipliers = { StockA: 1, StockB: 1, StockC: 1, Gold: 1, Oil: 1, RealEstate: 1 };
  const targetFreezes = {}; // targetSocketId -> [assetKeys]

  activeCards.forEach(action => {
    const sourcePlayer = room.players[action.sourceId];
    const targetPlayer = room.players[action.targetPlayerId];

    switch (action.cardType) {
      case 'hacker':
        if (!targetPlayer) break;
        roundLogs.push(`⚡ [卡牌] ${action.sourceName} 使用了【駭客入侵卡】瞄準 ${targetPlayer.name}！`);
        if (targetPlayer.shieldCount > 0) {
          targetPlayer.shieldCount--;
          roundLogs.push(`🛡️ [護盾] ${targetPlayer.name} 的【保險護盾】成功抵擋了駭客入侵！(剩餘護盾: ${targetPlayer.shieldCount})`);
        } else {
          const stolenCash = Math.round(targetPlayer.cash * 0.1);
          targetPlayer.cash -= stolenCash;
          sourcePlayer.cash += stolenCash;
          roundLogs.push(`💸 [駭客] 成功竊取 ${targetPlayer.name} 現金 $${stolenCash.toLocaleString()}！`);
        }
        break;

      case 'tax_audit':
        if (!targetPlayer) break;
        roundLogs.push(`⚡ [卡牌] ${action.sourceName} 使用了【查稅申報卡】瞄準 ${targetPlayer.name}！`);
        if (targetPlayer.shieldCount > 0) {
          targetPlayer.shieldCount--;
          roundLogs.push(`🛡️ [護盾] ${targetPlayer.name} 的【保險護盾】成功抵擋了稅務稽查！(剩餘護盾: ${targetPlayer.shieldCount})`);
        } else {
          // Calculate assets value (excluding cash)
          let totalAssetsVal = 0;
          for (const assetKey in targetPlayer.assets) {
            totalAssetsVal += targetPlayer.assets[assetKey] * currentPrices[assetKey];
          }
          const tax = Math.round(totalAssetsVal * 0.05);
          targetPlayer.cash = Math.max(0, targetPlayer.cash - tax);
          roundLogs.push(`⚖️ [查稅] ${targetPlayer.name} 被強制徵收 5% 資產稅金計 $${tax.toLocaleString()}！`);
        }
        break;

      case 'property_dump':
        roundLogs.push(`⚡ [卡牌] ${action.sourceName} 使用了【低價房產拋售卡】！`);
        priceMultipliers.RealEstate *= 0.75;
        roundLogs.push(`📉 [房市] 市場上傳出房產低價拋售潮，下回合房價將下跌 25%！`);
        break;

      case 'rumor':
        if (!ASSETS[action.targetAsset]) break;
        roundLogs.push(`⚡ [卡牌] ${action.sourceName} 使用了【謠言卡】抹黑 ${ASSETS[action.targetAsset].name}！`);
        priceMultipliers[action.targetAsset] *= 0.75;
        roundLogs.push(`📉 [市場] 謠言滿天飛！${ASSETS[action.targetAsset].name} 下回合將暴跌 25%！`);
        break;

      case 'pump':
        if (!ASSETS[action.targetAsset]) break;
        roundLogs.push(`⚡ [卡牌] ${action.sourceName} 使用了【拉抬股價卡】炒作 ${ASSETS[action.targetAsset].name}！`);
        priceMultipliers[action.targetAsset] *= 1.20;
        roundLogs.push(`🚀 [市場] 游資炒作！${ASSETS[action.targetAsset].name} 下回合將暴漲 20%！`);
        break;

      case 'freeze':
        if (!targetPlayer || !ASSETS[action.targetAsset]) break;
        roundLogs.push(`⚡ [卡牌] ${action.sourceName} 使用了【交易凍結卡】限制 ${targetPlayer.name} 的 ${ASSETS[action.targetAsset].name} 交易！`);
        if (targetPlayer.shieldCount > 0) {
          targetPlayer.shieldCount--;
          roundLogs.push(`🛡️ [護盾] ${targetPlayer.name} 的【保險護盾】抵擋了交易凍結！`);
        } else {
          if (!targetFreezes[action.targetPlayerId]) {
            targetFreezes[action.targetPlayerId] = [];
          }
          targetFreezes[action.targetPlayerId].push(action.targetAsset);
          roundLogs.push(`❄️ [凍結] ${targetPlayer.name} 下回合將無法交易 ${ASSETS[action.targetAsset].name}！`);
        }
        break;

      default:
        break;
    }
  });

  // Apply next freezes to players for next turn
  for (const playerId in room.players) {
    const player = room.players[playerId];
    player.frozenAssets = targetFreezes[playerId] || [];
  }

  // 3. Compute Price Adjustments for next turn based on Players' Net trades & Events
  for (const assetKey in ASSETS) {
    const netTrade = totalBought[assetKey] - totalSold[assetKey];
    let playerImpact = 0;

    // Supply and demand price impact calculation
    if (netTrade !== 0) {
      // Scale impact by asset base price and trading volume
      // More trades = more impact, but diminishing returns (using logarithmic scaling or simple division)
      // Cap max impact from player trades at +30% or -30%
      const volumeScale = ASSETS[assetKey].basePrice * 10; // reference amount
      playerImpact = Math.tanh(netTrade / 20) * 0.25; // max 25% change from players
    }

    // Apply global capital reallocation:
    // If one asset surges due to heavy buying, other assets experience slight downward pressure (e.g. money flow effect)
    let reallocationImpact = 0;
    let netTradeOtherCount = 0;
    for (const otherKey in ASSETS) {
      if (otherKey !== assetKey) {
        const otherNetTrade = totalBought[otherKey] - totalSold[otherKey];
        if (otherNetTrade > 0) {
          netTradeOtherCount += otherNetTrade;
        }
      }
    }
    if (netTradeOtherCount > 0) {
      reallocationImpact = -Math.min(0.05, (netTradeOtherCount / 100) * 0.01);
    }

    // Event Impact
    let eventImpact = 0;
    const rand = Math.random() * 0.1 - 0.05; // -5% to +5% random fluctuation

    switch (event) {
      case 'financial_crisis':
        if (assetKey === 'StockA') eventImpact = -0.55;
        else if (assetKey === 'StockB') eventImpact = -0.40;
        else if (assetKey === 'StockC') eventImpact = -0.20;
        else if (assetKey === 'Gold') eventImpact = 0.40;
        else if (assetKey === 'Oil') eventImpact = -0.28;
        else if (assetKey === 'RealEstate') eventImpact = -0.35;
        break;
      case 'pandemic':
        if (assetKey === 'StockA') eventImpact = 0.48;
        else if (assetKey === 'StockB') eventImpact = 0.07;
        else if (assetKey === 'StockC') eventImpact = -0.15;
        else if (assetKey === 'Gold') eventImpact = 0.15;
        else if (assetKey === 'Oil') eventImpact = -0.42;
        else if (assetKey === 'RealEstate') eventImpact = -0.20;
        break;
      case 'housing_boom':
        if (assetKey === 'RealEstate') eventImpact = 0.42;
        else if (assetKey.startsWith('Stock')) eventImpact = -0.12;
        break;
      case 'housing_crash':
        if (assetKey === 'RealEstate') eventImpact = -0.40;
        else if (assetKey === 'Gold') eventImpact = 0.15;
        break;
      case 'oil_crisis':
        if (assetKey === 'Oil') eventImpact = 0.62;
        else if (assetKey.startsWith('Stock')) eventImpact = -0.15;
        break;
      case 'tech_breakthrough':
        if (assetKey === 'StockA') eventImpact = 0.52;
        else if (assetKey === 'StockB') eventImpact = 0.20;
        else if (assetKey === 'Oil') eventImpact = -0.12;
        break;
      case 'inflation_surge':
        if (assetKey === 'Gold') eventImpact = 0.32;
        else if (assetKey === 'RealEstate') eventImpact = 0.22;
        else if (assetKey.startsWith('Stock')) eventImpact = Math.random() * 0.25 - 0.10;
        break;
      default:
        break;
    }

    // Apply combined changes to get NEXT prices
    let multiplier = (1 + playerImpact + eventImpact + reallocationImpact + rand) * priceMultipliers[assetKey];
    
    // Safety constraints (clamp price changes to avoid hyper-collapse/hyper-expansion in a single turn)
    multiplier = Math.max(0.3, Math.min(3.0, multiplier));

    nextPrices[assetKey] = Math.round(currentPrices[assetKey] * multiplier);
    
    // Enforce minimum price of $5 to prevent asset going to $0
    if (nextPrices[assetKey] < 5) nextPrices[assetKey] = 5;

    // Log significant changes
    const pctChange = Math.round(((nextPrices[assetKey] - currentPrices[assetKey]) / currentPrices[assetKey]) * 100);
    const sign = pctChange >= 0 ? '+' : '';
    roundLogs.push(`📈 [行情] ${ASSETS[assetKey].name}: $${currentPrices[assetKey]} -> $${nextPrices[assetKey]} (${sign}${pctChange}%)`);

    // Record history
    room.market.history[assetKey].push(nextPrices[assetKey]);
  }

  // Update room prices
  room.market.prices = nextPrices;

  // 4. Calculate Interest on Cash
  let interestRate = BASE_INTEREST;
  if (event === 'financial_crisis') {
    interestRate = 0.005; // drop to 0.5% during crisis
  } else if (event === 'inflation_surge') {
    interestRate = 0; // cash loses power
  }

  for (const playerId in room.players) {
    const player = room.players[playerId];
    if (interestRate > 0 && player.cash > 0) {
      const earned = Math.round(player.cash * interestRate);
      player.cash += earned;
      roundLogs.push(`🏦 [利息] ${player.name} 定存獲得利息 $${earned.toLocaleString()}`);
    }
    
    // Recalculate Net Worth with NEW prices
    player.netWorth = calculateNetWorth(player, nextPrices);

    // --- ALL-IN / Concentration Penalty Check ---
    let maxConcentratedAssetKey = null;
    let maxConcentrationPct = 0;
    let maxConcentratedValue = 0;

    for (const assetKey in ASSETS) {
      const val = player.assets[assetKey] * nextPrices[assetKey];
      const pct = player.netWorth > 0 ? (val / player.netWorth) : 0;
      if (pct > maxConcentrationPct) {
        maxConcentrationPct = pct;
        maxConcentratedAssetKey = assetKey;
        maxConcentratedValue = val;
      }
    }

    // If a single speculative asset occupies >= 80% of their net worth
    if (maxConcentrationPct >= 0.80 && maxConcentratedAssetKey) {
      const penalty = Math.round(maxConcentratedValue * 0.08); // 8% penalty on concentrated asset value
      player.cash -= penalty;
      roundLogs.push(`⚠️ [風險警告] 偵測到 ${player.name} 的資產過度集中於 ${ASSETS[maxConcentratedAssetKey].name}（佔比達 ${Math.round(maxConcentrationPct * 100)}%），違反分散風險原則。扣除 8% 的「集中度風險管理費」共 $${penalty.toLocaleString()}。`);

      if (player.cash < 0) {
        const deficit = -player.cash;
        const unitsNeeded = Math.ceil(deficit / nextPrices[maxConcentratedAssetKey]);
        const actualDeducted = Math.min(player.assets[maxConcentratedAssetKey], unitsNeeded);
        player.assets[maxConcentratedAssetKey] -= actualDeducted;
        player.cash += actualDeducted * nextPrices[maxConcentratedAssetKey];
        roundLogs.push(`💸 [強制平倉] 因現金不足支付風險費，${player.name} 的 ${ASSETS[maxConcentratedAssetKey].name} 被強制變賣 ${actualDeducted} 單位。`);
      }
      
      // Recalculate Net Worth again after penalty and potential liquidation
      player.netWorth = calculateNetWorth(player, nextPrices);
    }
    // ---------------------------------------------
  }

  // 5. Setup Next Event
  room.events.active = room.events.next;
  room.events.next = drawRandomEvent(room.events.active);

  // 6. Reset Turn states for all players
  for (const playerId in room.players) {
    const player = room.players[playerId];
    player.locked = false;
    player.shopCards = drawShopCards();
    player.boughtCardsThisTurn = [];
    player.turnActions = {
      buy: { StockA: 0, StockB: 0, StockC: 0, Gold: 0, Oil: 0, RealEstate: 0 },
      sell: { StockA: 0, StockB: 0, StockC: 0, Gold: 0, Oil: 0, RealEstate: 0 },
      cardsPlayed: []
    };
  }

  // Store logs (capped)
  room.logs.push(roundLogs);
  if (room.logs.length > MAX_LOG_ROUNDS) room.logs = room.logs.slice(-MAX_LOG_ROUNDS);
  room.lastActivityAt = Date.now();

  // 7. Check Victory conditions
  let winners = [];
  const target = room.settings.targetNetWorth;

  for (const playerId in room.players) {
    const player = room.players[playerId];
    if (player.netWorth >= target) {
      winners.push(player);
    }
  }

  // If we have winners, or max rounds reached
  const isGameOver = winners.length > 0 || room.round >= room.settings.maxRounds;

  if (isGameOver) {
    room.status = 'gameover';
    room.gameOverAt = Date.now();
    
    // If no one hit target, find the highest net worth player(s)
    if (winners.length === 0) {
      let maxNetWorth = -1;
      for (const playerId in room.players) {
        const player = room.players[playerId];
        if (player.netWorth > maxNetWorth) {
          maxNetWorth = player.netWorth;
          winners = [player];
        } else if (player.netWorth === maxNetWorth) {
          winners.push(player);
        }
      }
    }

    // Sort winners descending
    winners.sort((a, b) => b.netWorth - a.netWorth);

    io.to(roomCode).emit('game_over', {
      round: room.round,
      winners: winners.map(w => ({ name: w.name, netWorth: w.netWorth })),
      finalPlayers: Object.values(room.players).map(p => ({
        name: p.name,
        netWorth: p.netWorth,
        cash: p.cash,
        assets: p.assets
      })),
      logs: room.logs
    });
  } else {
    // Continue next round. Only the ACTIVE event is public; the next event
    // is revealed solely through the insider card. Shop cards are private.
    room.round++;
    emitPersonalized(room, 'round_start', (p) => ({
      round: room.round,
      market: room.market,
      events: { active: room.events.active },
      players: publicPlayers(room),
      self: privatePlayer(p),
      logs: roundLogs
    }));

    // Start timer for the new round
    startTurnTimer(roomCode);
  }
}

// Socket.io Connection Logic
io.on('connection', (socket) => {
  // Create Room
  socket.on('create_room', (payload) => {
    if (rateLimited(socket)) return socket.emit('error_msg', { message: '操作太頻繁，請稍後再試。' });
    const { username, settings } = payload || {};
    const roomCode = generateRoomCode();
    const room = createRoom(roomCode, settings && typeof settings === 'object' ? settings : {});
    const player = makePlayer(socket, sanitizeName(username, '房主'), true);
    room.players[player.id] = player;
    rooms.set(roomCode, room);
    socket.join(roomCode);
    socket.emit('room_created', {
      roomCode, player: privatePlayer(player), token: player.token, settings: room.settings
    });
    emitLobbyPlayers(roomCode, room);
  });

  // Join Room
  socket.on('join_room', (payload) => {
    if (rateLimited(socket)) return socket.emit('error_msg', { message: '操作太頻繁，請稍後再試。' });
    const { username, roomCode } = payload || {};
    const code = typeof roomCode === 'string' ? roomCode.toUpperCase().trim() : '';
    const room = rooms.get(code);
    if (!room) return socket.emit('error_msg', { message: '找不到該房間號碼！' });
    if (room.status !== 'lobby') return socket.emit('error_msg', { message: '遊戲已經開始或已結束！' });
    if (Object.keys(room.players).length >= 8) {
      return socket.emit('error_msg', { message: '房間已滿（上限 8 人）！' });
    }
    const player = makePlayer(
      socket, sanitizeName(username, `玩家 ${Object.keys(room.players).length + 1}`), false);
    room.players[player.id] = player;
    room.lastActivityAt = Date.now();
    socket.join(code);
    socket.emit('room_joined', {
      roomCode: code, player: privatePlayer(player), token: player.token, settings: room.settings
    });
    emitLobbyPlayers(code, room);
  });

  // Reconnect with secret token (seat kept for RECONNECT_GRACE_MS)
  socket.on('rejoin_room', (payload) => {
    const { roomCode, token } = payload || {};
    const code = typeof roomCode === 'string' ? roomCode.toUpperCase().trim() : '';
    const room = rooms.get(code);
    const player = room && typeof token === 'string'
      ? Object.values(room.players).find(p => p.token === token) : null;
    if (!room || !player) return socket.emit('rejoin_failed', {});
    if (player.disconnectTimer) {
      clearTimeout(player.disconnectTimer);
      player.disconnectTimer = null;
    }
    player.socketId = socket.id;
    room.lastActivityAt = Date.now();
    socket.join(code);
    socket.emit('rejoin_state', {
      roomCode: code, status: room.status, settings: room.settings,
      round: room.round, market: room.market,
      events: { active: room.events.active },
      players: publicPlayers(room), self: privatePlayer(player),
      timeRemaining: room.timeRemaining,
      logs: room.logs.length ? room.logs[room.logs.length - 1] : []
    });
    emitLobbyPlayers(code, room);
    emitLeaderboard(code, room);
  });

  // Start Game
  socket.on('start_game', (payload) => {
    const roomCode = payload && payload.roomCode;
    const room = rooms.get(roomCode);
    if (!room || room.status !== 'lobby') return;
    const me = findPlayerBySocket(room, socket.id);
    if (!me || !me.isHost) return socket.emit('error_msg', { message: '只有房主可以開始遊戲！' });

    room.status = 'playing';
    room.round = 1;
    room.lastActivityAt = Date.now();
    room.events.active = 'normal_market';
    room.events.next = drawRandomEvent('normal_market');

    emitPersonalized(room, 'game_started', (p) => ({
      round: room.round,
      market: room.market,
      events: { active: room.events.active },
      players: publicPlayers(room),
      self: privatePlayer(p)
    }));
    startTurnTimer(roomCode);
  });

  // Buy Cards Action (instant deduction)
  socket.on('buy_card', (payload) => {
    const { roomCode, cardType } = payload || {};
    const room = rooms.get(roomCode);
    if (!room || room.status !== 'playing') return;
    const player = findPlayerBySocket(room, socket.id);
    if (!player) return;
    if (player.locked) return socket.emit('error_msg', { message: '本回合已鎖定，無法再買卡！' });
    if (!CARDS[cardType]) return;
    if (!player.shopCards.includes(cardType)) {
      return socket.emit('error_msg', { message: '本回合您的商店沒有此卡牌！' });
    }
    if (player.boughtCardsThisTurn.includes(cardType)) {
      return socket.emit('error_msg', { message: '此卡牌本回合已被您買走！' });
    }
    const card = CARDS[cardType];
    if (player.cash < card.cost) {
      return socket.emit('error_msg', { message: '資金不足，無法購買此卡牌！' });
    }
    player.cash -= card.cost;
    player.cards[cardType]++;
    player.boughtCardsThisTurn.push(cardType);
    if (cardType === 'shield') {
      player.cards.shield--;
      player.shieldCount++;
    }
    player.netWorth = calculateNetWorth(player, room.market.prices);
    room.lastActivityAt = Date.now();
    socket.emit('player_card_bought', {
      cash: player.cash, cards: player.cards, shieldCount: player.shieldCount,
      netWorth: player.netWorth, boughtCardsThisTurn: player.boughtCardsThisTurn
    });
    emitLeaderboard(roomCode, room);
  });

  // Lock Actions (Transactions and Cards played)
  socket.on('lock_turn', (payload) => {
    const { roomCode, buyActions, sellActions, cardsPlayed } = payload || {};
    const room = rooms.get(roomCode);
    if (!room || room.status !== 'playing') return;
    const player = findPlayerBySocket(room, socket.id);
    if (!player) return;
    if (player.locked) return socket.emit('error_msg', { message: '本回合已鎖定，不能重複送出！' });

    const cleanQty = (obj) => {
      const out = {};
      for (const key in ASSETS) {
        const v = obj && typeof obj === 'object' ? obj[key] : 0;
        out[key] = (typeof v === 'number' && Number.isInteger(v) && v > 0)
          ? Math.min(v, 100000) : 0;
      }
      return out;
    };
    player.turnActions.buy = cleanQty(buyActions);
    player.turnActions.sell = cleanQty(sellActions);

    const validatedCardsPlayed = [];
    if (Array.isArray(cardsPlayed)) {
      for (const cardUse of cardsPlayed.slice(0, 20)) {
        if (!cardUse || typeof cardUse !== 'object') continue;
        const { cardType, targetPlayerId, targetAsset } = cardUse;
        if (!CARDS[cardType] || cardType === 'insider' || cardType === 'shield') continue;
        if (!(player.cards[cardType] > 0)) continue;
        const needsPlayer = ['hacker', 'tax_audit', 'freeze'].includes(cardType);
        const needsAsset = ['rumor', 'pump', 'freeze'].includes(cardType);
        if (needsPlayer && (!room.players[targetPlayerId] || targetPlayerId === player.id)) continue;
        if (needsAsset && !ASSETS[targetAsset]) continue;
        player.cards[cardType]--;
        validatedCardsPlayed.push({
          cardType,
          targetPlayerId: needsPlayer ? targetPlayerId : null,
          targetAsset: needsAsset ? targetAsset : null
        });
      }
    }
    player.turnActions.cardsPlayed = validatedCardsPlayed;
    player.locked = true;
    room.lastActivityAt = Date.now();

    socket.emit('turn_locked', { cards: player.cards, locked: true });
    io.to(roomCode).emit('player_locked_status', { playerId: player.id, locked: true });

    const connected = Object.values(room.players).filter(p => p.socketId);
    if (connected.length > 0 && connected.every(p => p.locked)) {
      resolveTurn(roomCode);
    }
  });

  // Insider card: the ONLY way to peek at the next event. It may be fake
  // news, but the player is not told whether it is.
  socket.on('use_insider_card', (payload) => {
    const roomCode = payload && payload.roomCode;
    const room = rooms.get(roomCode);
    if (!room || room.status !== 'playing') return;
    const player = findPlayerBySocket(room, socket.id);
    if (!player) return;
    if (player.locked) return socket.emit('error_msg', { message: '本回合已鎖定，無法再使用卡牌！' });
    if (!(player.cards.insider > 0)) {
      return socket.emit('error_msg', { message: '您沒有內線交易卡！' });
    }
    player.cards.insider--;
    const realEventKey = room.events.next;
    let displayEventKey = realEventKey;
    if (Math.random() > 0.65) {
      const opposites = {
        housing_boom: 'housing_crash', housing_crash: 'housing_boom',
        financial_crisis: 'tech_breakthrough', tech_breakthrough: 'financial_crisis',
        normal_market: 'financial_crisis'
      };
      let fakeKey = opposites[realEventKey];
      if (!fakeKey || !EVENTS[fakeKey]) {
        const allKeys = Object.keys(EVENTS).filter(k => k !== realEventKey);
        fakeKey = allKeys[Math.floor(Math.random() * allKeys.length)];
      }
      displayEventKey = fakeKey;
    }
    socket.emit('insider_info_revealed', {
      cards: player.cards,
      nextEvent: {
        key: displayEventKey,
        name: EVENTS[displayEventKey].name,
        desc: EVENTS[displayEventKey].desc
      }
    });
  });

  // Disconnect: keep the seat for a grace period so the player can rejoin.
  socket.on('disconnect', () => {
    for (const [roomCode, room] of rooms.entries()) {
      const player = findPlayerBySocket(room, socket.id);
      if (!player) continue;
      player.socketId = null;
      emitLobbyPlayers(roomCode, room);
      emitLeaderboard(roomCode, room);
      player.disconnectTimer = setTimeout(() => {
        delete room.players[player.id];
        if (Object.keys(room.players).length === 0) {
          if (room.turnTimer) clearInterval(room.turnTimer);
          rooms.delete(roomCode);
          return;
        }
        if (player.isHost) {
          const next = Object.values(room.players).find(p => p.socketId)
            || Object.values(room.players)[0];
          if (next) next.isHost = true;
        }
        emitLobbyPlayers(roomCode, room);
        emitLeaderboard(roomCode, room);
      }, RECONNECT_GRACE_MS);
      // If everyone still connected has locked, don't stall the round.
      if (room.status === 'playing') {
        const connected = Object.values(room.players).filter(p => p.socketId);
        if (connected.length > 0 && connected.every(p => p.locked)) {
          resolveTurn(roomCode);
        }
      }
      break;
    }
  });
});

// Room TTL cleanup: drop game-over rooms after 30 min, idle rooms after 2 h.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    const expired = (room.gameOverAt && now - room.gameOverAt > 30 * 60 * 1000)
      || (now - room.lastActivityAt > 2 * 60 * 60 * 1000);
    if (expired) {
      if (room.turnTimer) clearInterval(room.turnTimer);
      for (const p of Object.values(room.players)) {
        if (p.disconnectTimer) clearTimeout(p.disconnectTimer);
      }
      rooms.delete(code);
    }
  }
  for (const [ip, arr] of rateBuckets.entries()) {
    if (!arr.length || now - arr[arr.length - 1] > 60000) rateBuckets.delete(ip);
  }
}, 5 * 60 * 1000).unref();

// Start listening
server.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
