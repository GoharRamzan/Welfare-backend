const pool = require("../config/db");

const normalizeCNIC = (value) =>
    String(value || "").replace(/\D/g, "");

// GET BENEFICIARIES + SEARCH + PAGINATION
exports.getBeneficiaries = async (req, res) => {
    try {
        const search = String(req.query.search || "").trim();
        const page = Math.max(parseInt(req.query.page) || 1, 1);
        const limit = 20;
        const offset = (page - 1) * limit;

        const values = [];
        let where = "";

        if (search) {
            values.push(`%${search}%`);
            where = `
                WHERE beneficiary_code ILIKE $1
                OR full_name ILIKE $1
                OR father_name ILIKE $1
                OR cnic ILIKE $1
                OR phone ILIKE $1
                OR whatsapp_number ILIKE $1
                OR address ILIKE $1
            `;
        }

        const countResult = await pool.query(
            `SELECT COUNT(*) FROM beneficiaries ${where}`,
            values
        );

        const total = Number(countResult.rows[0].count);

        const result = await pool.query(
            `SELECT * FROM beneficiaries
             ${where}
             ORDER BY created_at DESC, id DESC
             LIMIT $${values.length + 1}
             OFFSET $${values.length + 2}`,
            [...values, limit, offset]
        );

        res.json({
            success: true,
            data: result.rows,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit),
            },
        });
    } catch (error) {
        console.error("Get Beneficiaries Error:", error);
        res.status(500).json({
            success: false,
            message: "Beneficiaries load nahi ho sake.",
        });
    }
};

// GET SINGLE BENEFICIARY
exports.getBeneficiaryById = async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT * FROM beneficiaries WHERE id = $1",
            [req.params.id]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                success: false,
                message: "Beneficiary nahi mila.",
            });
        }

        res.json({ success: true, data: result.rows[0] });
    } catch (error) {
        console.error("Get Beneficiary Error:", error);
        res.status(500).json({
            success: false,
            message: "Beneficiary load nahi ho saka.",
        });
    }
};

// CREATE BENEFICIARY
exports.createBeneficiary = async (req, res) => {
    const db = await pool.connect();

    try {
        const {
            full_name,
            father_name,
            address,
            cnic,
            phone,
            whatsapp_number,
        } = req.body;

        if (!full_name?.trim()) {
            return res.status(400).json({
                success: false,
                message: "Beneficiary name zaroori hai.",
            });
        }

        const normalized = normalizeCNIC(cnic);

        if (cnic && normalized.length !== 13) {
            return res.status(400).json({
                success: false,
                message: "CNIC 13 digits ka hona chahiye.",
            });
        }

        await db.query("BEGIN");

        const result = await db.query(
            `INSERT INTO beneficiaries
             (full_name, father_name, address, cnic, phone, whatsapp_number)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING *`,
            [
                full_name.trim(),
                father_name || null,
                address || null,
                cnic || null,
                phone || null,
                whatsapp_number || null,
            ]
        );

        const beneficiary = result.rows[0];
        const code = `BEN-${String(beneficiary.id).padStart(6, "0")}`;

        const updated = await db.query(
            `UPDATE beneficiaries
             SET beneficiary_code = $1
             WHERE id = $2
             RETURNING *`,
            [code, beneficiary.id]
        );

        await db.query("COMMIT");

        res.status(201).json({
            success: true,
            message: "Beneficiary successfully add ho gaya.",
            data: updated.rows[0],
        });
    } catch (error) {
        await db.query("ROLLBACK");
        console.error("Create Beneficiary Error:", error);

        res.status(400).json({
            success: false,
            message: error.code === "23505"
                ? "Ye CNIC pehle se kisi beneficiary ka registered hai."
                : "Beneficiary create nahi ho saka.",
        });
    } finally {
        db.release();
    }
};

// UPDATE BENEFICIARY
exports.updateBeneficiary = async (req, res) => {
    try {
        const {
            full_name,
            father_name,
            address,
            cnic,
            phone,
            whatsapp_number,
        } = req.body;

        if (!full_name?.trim()) {
            return res.status(400).json({
                success: false,
                message: "Beneficiary name zaroori hai.",
            });
        }

        const normalized = normalizeCNIC(cnic);

        if (cnic && normalized.length !== 13) {
            return res.status(400).json({
                success: false,
                message: "CNIC 13 digits ka hona chahiye.",
            });
        }

        const result = await pool.query(
            `UPDATE beneficiaries SET
                full_name = $1,
                father_name = $2,
                address = $3,
                cnic = $4,
                phone = $5,
                whatsapp_number = $6,
                updated_at = CURRENT_TIMESTAMP
             WHERE id = $7
             RETURNING *`,
            [
                full_name.trim(),
                father_name || null,
                address || null,
                cnic || null,
                phone || null,
                whatsapp_number || null,
                req.params.id,
            ]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                success: false,
                message: "Beneficiary nahi mila.",
            });
        }

        res.json({
            success: true,
            message: "Beneficiary update ho gaya.",
            data: result.rows[0],
        });
    } catch (error) {
        console.error("Update Beneficiary Error:", error);

        res.status(400).json({
            success: false,
            message: error.code === "23505"
                ? "Ye CNIC kisi doosre beneficiary ka registered hai."
                : "Beneficiary update nahi ho saka.",
        });
    }
};

// BENEFICIARY APPLICATION HISTORY
exports.getBeneficiaryApplications = async (req, res) => {
    try {
        const beneficiaryId = req.params.id;
        const page = Math.max(parseInt(req.query.page) || 1, 1);
        const limit = 20;
        const offset = (page - 1) * limit;

        const beneficiary = await pool.query(
            "SELECT id FROM beneficiaries WHERE id = $1",
            [beneficiaryId]
        );

        if (!beneficiary.rows.length) {
            return res.status(404).json({
                success: false,
                message: "Beneficiary nahi mila.",
            });
        }

        const countResult = await pool.query(
            "SELECT COUNT(*) FROM applications WHERE beneficiary_id = $1",
            [beneficiaryId]
        );

        const result = await pool.query(
            `SELECT * FROM applications
             WHERE beneficiary_id = $1
             ORDER BY created_at DESC, id DESC
             LIMIT $2 OFFSET $3`,
            [beneficiaryId, limit, offset]
        );

        const total = Number(countResult.rows[0].count);

        res.json({
            success: true,
            data: result.rows,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit),
            },
        });
    } catch (error) {
        console.error("Beneficiary Applications Error:", error);
        res.status(500).json({
            success: false,
            message: "Application history load nahi ho saki.",
        });
    }
};