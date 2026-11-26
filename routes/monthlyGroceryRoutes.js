
const express = require("express");
const router = express.Router();

const authMiddleware = require("../middleware/authMiddleware");

const {
    getMonthlyGrocery,
    getMonthlyGroceryStats,
    getMonthlyGroceryById,
    createMonthlyGrocery,
    updateMonthlyGrocery,
    deleteMonthlyGrocery,
} = require("../controllers/monthlyGroceryController");

router.use(authMiddleware);

router.get("/stats", getMonthlyGroceryStats);
router.get("/", getMonthlyGrocery);
router.post("/", createMonthlyGrocery);

router.get("/:id", getMonthlyGroceryById);
router.put("/:id", updateMonthlyGrocery);
router.delete("/:id", deleteMonthlyGrocery);

module.exports = router;
