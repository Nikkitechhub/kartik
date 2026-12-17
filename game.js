
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" }
});

const PORT = process.env.PORT || 3000;
const rooms = new Map();

app.use(express.static(path.join(__dirname, "public")));

app.get("/health", (req, res) => {
  res.json({ ok: true, rooms: rooms.size });
});

function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;

  do {
    code = Array.from({ length: 5 }, () =>
      chars[Math.floor(Math.random() * chars.length)]
    ).join("");
  } while (rooms.has(code));

  return code;
}

function cleanName(value) {
  return String(value || "Runner")
    .replace(/[<>]/g, "")
    .trim()
    .slice(0, 16) || "Runner";
}

function sendRoom(code) {
  const room = rooms.get(code);
  if (!room) return;

  io.to(code).emit("room:update", {
    code,
    status: room.status,
    players: [...room.players.values()],
    countdownEndsAt: room.countdownEndsAt,
    winner: room.winner
  });
}

function leaveRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;

  const room = rooms.get(code);

  socket.leave(code);
  socket.data.roomCode = null;

  if (!room) return;

  room.players.delete(socket.id);

  if (room.players.size === 0) {
    rooms.delete(code);
    return;
  }

  if (room.status === "racing" &&
      room.players.size === 1) {
    const remaining = [...room.players.values()][0];

    room.status = "finished";
    room.winner = {
      id: remaining.id,
      name: remaining.name,
      reason: "opponent-left"
    };
  } else if (room.status !== "finished") {
    room.status = "waiting";
    room.winner = null;
    room.countdownEndsAt = null;
  }

  sendRoom(code);
}

io.on("connection", socket => {

  socket.on("room:create", (data = {}, callback = () => {}) => {
    leaveRoom(socket);

    const code = makeCode();

    const room = {
      status: "waiting",
      players: new Map(),
      countdownEndsAt: null,
      winner: null
    };

    room.players.set(socket.id, {
      id: socket.id,
      name: cleanName(data.name),
      lane: 1,
      jump: false,
      slide: false,
      score: 0,
      coins: 0,
      alive: true,
      ready: false
    });

    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;

    callback({
      ok: true,
      code,
      playerId: socket.id
    });

    sendRoom(code);
  });

  socket.on("room:join", (data = {}, callback = () => {}) => {
    leaveRoom(socket);

    const code = String(data.code || "")
      .trim().toUpperCase();

    const room = rooms.get(code);

    if (!room)
      return callback({
        ok: false,
        error: "Room not found."
      });

    if (room.players.size >= 2)
      return callback({
        ok: false,
        error: "Room is full."
      });

    if (room.status === "racing")
      return callback({
        ok: false,
        error: "Race already started."
      });

    room.players.set(socket.id, {
      id: socket.id,
      name: cleanName(data.name),
      lane: 1,
      jump: false,
      slide: false,
      score: 0,
      coins: 0,
      alive: true,
      ready: false
    });

    socket.join(code);
    socket.data.roomCode = code;

    callback({
      ok: true,
      code,
      playerId: socket.id
    });

    sendRoom(code);
  });

  socket.on("player:input", input => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);

    if (!player || room.status !== "racing" ||
        !player.alive) return;

    player.lane = Math.max(
      0,
      Math.min(2, Number(input.lane) || 0)
    );

    player.jump = Boolean(input.jump);
    player.slide = Boolean(input.slide);

    socket.to(room.code).emit("player:state", {
      id: player.id,
      lane: player.lane,
      jump: player.jump,
      slide: player.slide
    });
  });

  socket.on("player:progress", data => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);

    if (!player || room.status !== "racing" ||
        !player.alive) return;

    player.score = Math.max(
      player.score,
      Math.min(10000000, Number(data.score) || 0)
    );

    player.coins = Math.max(
      player.coins,
      Math.min(1000000, Number(data.coins) || 0)
    );

    socket.to(room.code).emit("player:progress", {
      id: player.id,
      score: player.score,
      coins: player.coins
    });
  });

  socket.on("player:eliminated", () => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);

    if (!room || !player ||
        room.status !== "racing" ||
        !player.alive) return;

    player.alive = false;

    const alive = [...room.players.values()]
      .filter(p => p.alive);

    room.status = "finished";

    if (alive.length === 1) {
      room.winner = {
        id: alive[0].id,
        name: alive[0].name,
        reason: "race"
      };
    } else {
      room.winner = {
        id: null,
        name: "Draw",
        reason: "draw"
      };
    }

    sendRoom(room.code);
  });

  socket.on("race:ready", () => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);

    if (!room || !player ||
        room.players.size !== 2 ||
        room.status === "racing" ||
        room.status === "countdown") return;

    player.ready = true;

    const players = [...room.players.values()];

    if (players.every(p => p.ready)) {

      room.status = "countdown";
      room.countdownEndsAt = Date.now() + 3500;
      room.winner = null;

      players.forEach(p => {
        p.score = 0;
        p.coins = 0;
        p.alive = true;
        p.lane = 1;
        p.jump = false;
        p.slide = false;
      });

      sendRoom(room.code);

      setTimeout(() => {
        const current = rooms.get(room.code);

        if (!current ||
            current.status !== "countdown") return;

        current.status = "racing";
        current.countdownEndsAt = null;

        sendRoom(room.code);
      }, 3500);

    } else {
      sendRoom(room.code);
    }
  });

  socket.on("race:leave", () => leaveRoom(socket));

  socket.on("disconnect", () => leaveRoom(socket));

});

server.listen(PORT, () => {
  console.log(
    `NEON RUSH running at http://localhost:${PORT}`
  );
});
