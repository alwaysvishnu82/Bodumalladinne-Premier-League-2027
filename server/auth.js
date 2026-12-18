import jwt from "jsonwebtoken";
import { pool } from "./db.js";

export async function authenticate(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Please log in." });
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    // Check account status on every request so disabled users lose access immediately.
    const result = await pool.query(
      "SELECT id, full_name, username, role, active FROM users WHERE id=$1",
      [payload.id]
    );
    const user = result.rows[0];
    if (!user || !user.active) return res.status(401).json({ error: "This account is inactive. Contact the Super Admin." });
    req.user = { id: user.id, name: user.full_name, username: user.username, role: user.role };
    next();
  } catch (err) {
    if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
      return res.status(401).json({ error: "Session expired. Please log in again." });
    }
    next(err);
  }
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== "admin") return res.status(403).json({ error: "Admin permission required." });
  next();
}
