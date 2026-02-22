/**
 * Strangerz - Signaling Server
 * Handles: user queuing, random pairing, WebRTC signaling,
 * nickname exchange, emoji reactions, skip & disconnect
 */

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: "*", // Allow all origins (your Netlify frontend)
    methods: ["GET", "POST"],
  },
});

// Health check route (Railway needs this)
app.get("/", (req, res) => {
  res.send("Strangerz signaling server is running ✅");
});

// --- State ---
let waitingUser = null; // Holds one waiting socket at a time
const pairs = new Map(); // Maps socketId -> partnerId

// --- Helpers ---
function getParter(socketId) {
  return pairs.get(socketId);
}

function unpair(socketId) {
  const partnerId = pairs.get(socketId);
  if (partnerId) {
    pairs.delete(socketId);
    pairs.delete(partnerId);
  }
  return partnerId;
}

// --- Socket.io Events ---
io.on("connection", (socket) => {
  console.log(`✅ Connected: ${socket.id}`);

  // User joins the queue with optional nickname
  socket.on("join-queue", ({ nickname }) => {
    socket.nickname = nickname || "Anonymous";

    if (waitingUser && waitingUser.id !== socket.id) {
      // Found a pair!
      const partner = waitingUser;
      waitingUser = null;

      // Register pair both ways
      pairs.set(socket.id, partner.id);
      pairs.set(partner.id, socket.id);

      // Tell both users they are matched
      // The "initiator" will create the WebRTC offer
      socket.emit("matched", {
        partnerId: partner.id,
        partnerNickname: partner.nickname,
        isInitiator: true,
      });

      partner.emit("matched", {
        partnerId: socket.id,
        partnerNickname: socket.nickname,
        isInitiator: false,
      });

      console.log(`🔗 Paired: ${socket.id} <-> ${partner.id}`);
    } else {
      // No one waiting, add to queue
      waitingUser = socket;
      socket.emit("waiting");
      console.log(`⏳ Waiting: ${socket.id}`);
    }
  });

  // --- WebRTC Signaling Relay ---

  // Relay WebRTC offer from initiator to partner
  socket.on("offer", ({ offer }) => {
    const partnerId = getParter(socket.id);
    if (partnerId) {
      io.to(partnerId).emit("offer", { offer, from: socket.id });
    }
  });

  // Relay WebRTC answer from partner back to initiator
  socket.on("answer", ({ answer }) => {
    const partnerId = getParter(socket.id);
    if (partnerId) {
      io.to(partnerId).emit("answer", { answer });
    }
  });

  // Relay ICE candidates between peers
  socket.on("ice-candidate", ({ candidate }) => {
    const partnerId = getParter(socket.id);
    if (partnerId) {
      io.to(partnerId).emit("ice-candidate", { candidate });
    }
  });

  // --- Chat ---
  socket.on("chat-message", ({ message }) => {
    const partnerId = getParter(socket.id);
    if (partnerId) {
      io.to(partnerId).emit("chat-message", {
        message,
        nickname: socket.nickname,
      });
    }
  });

  // --- Emoji Reactions ---
  socket.on("emoji-reaction", ({ emoji }) => {
    const partnerId = getParter(socket.id);
    if (partnerId) {
      io.to(partnerId).emit("emoji-reaction", { emoji });
    }
  });

  // --- Skip / Next Stranger ---
  socket.on("skip", () => {
    const partnerId = unpair(socket.id);

    if (partnerId) {
      // Tell partner they got skipped
      io.to(partnerId).emit("partner-left", { reason: "skipped" });
      // Put partner back in queue automatically
      const partnerSocket = io.sockets.sockets.get(partnerId);
      if (partnerSocket) {
        partnerSocket.emit("waiting");
        waitingUser = partnerSocket;
      }
    } else if (waitingUser && waitingUser.id === socket.id) {
      // Was in queue, just remove from queue
      waitingUser = null;
    }

    // Re-queue the skipper
    socket.emit("waiting");
    waitingUser = socket;
    console.log(`⏭ Skip: ${socket.id}`);
  });

  // --- Disconnect ---
  socket.on("disconnect", () => {
    console.log(`❌ Disconnected: ${socket.id}`);

    // Remove from waiting queue if present
    if (waitingUser && waitingUser.id === socket.id) {
      waitingUser = null;
    }

    // Notify partner
    const partnerId = unpair(socket.id);
    if (partnerId) {
      io.to(partnerId).emit("partner-left", { reason: "disconnected" });
    }
  });
});

// --- Start Server ---
const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`🚀 Strangerz server running on port ${PORT}`);
});
