const express = require("express");
const router = express.Router();

const {
    getBeneficiaries,
    getBeneficiaryById,
    createBeneficiary,
    updateBeneficiary,
    getBeneficiaryApplications,
} = require("../controllers/beneficiaryController");

const authMiddleware = require("../middleware/authMiddleware");

router.use(authMiddleware);

router.get("/", getBeneficiaries);
router.post("/", createBeneficiary);

router.get("/:id/applications", getBeneficiaryApplications);
router.get("/:id", getBeneficiaryById);
router.put("/:id", updateBeneficiary);

module.exports = router;