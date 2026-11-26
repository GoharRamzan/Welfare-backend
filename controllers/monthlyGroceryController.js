
const pool = require("../config/db");

const VALID_STATUSES = ["Approved", "Rejected", "Hold"];

function validId(value) {
    return /^\d+$/.test(String(value || ""));
}

function validMonth(value) {
    return Number.isInteger(Number(value)) &&
        Number(value) >= 1 &&
        Number(value) <= 12;
}

function validYear(value) {
    return Number.isInteger(Number(value)) &&
        Number(value) >= 2000 &&
        Number(value) <= 2100;
}

function validDate(value) {
    return !value || /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function buildFilters(query) {
    const conditions = [];
    const values = [];

    const add = (condition, value) => {
        values.push(value);
        conditions.push(condition.replace("?", `$${values.length}`));
    };

    if (query.month && query.month !== "all") {
        if (!validMonth(query.month)) {
            throw new Error("Invalid month.");
        }
        add("mg.month_number = ?", Number(query.month));
    }

    if (query.year && query.year !== "all") {
        if (!validYear(query.year)) {
            throw new Error("Invalid year.");
        }
        add("mg.year = ?", Number(query.year));
    }

    if (query.status && query.status !== "all") {
        if (!VALID_STATUSES.includes(query.status)) {
            throw new Error("Invalid status.");
        }
        add("mg.remarks = ?", query.status);
    }

    if (query.fromDate) {
        if (!validDate(query.fromDate)) {
            throw new Error("Invalid fromDate.");
        }
        add("mg.created_at::date >= ?", query.fromDate);
    }

    if (query.toDate) {
        if (!validDate(query.toDate)) {
            throw new Error("Invalid toDate.");
        }
        add("mg.created_at::date <= ?", query.toDate);
    }

    const search = String(query.search || "").trim();

    if (search) {
        values.push(`%${search}%`);
        const p = `$${values.length}`;

        conditions.push(`(
            mg.ref_no ILIKE ${p}
            OR mg.source_serial ILIKE ${p}
            OR b.beneficiary_code ILIKE ${p}
            OR b.full_name ILIKE ${p}
            OR b.father_name ILIKE ${p}
            OR b.cnic ILIKE ${p}
            OR b.phone ILIKE ${p}
            OR b.whatsapp_number ILIKE ${p}
            OR b.address ILIKE ${p}
        )`);
    }

    return {
        where: conditions.length
            ? `WHERE ${conditions.join(" AND ")}`
            : "",
        values,
    };
}

// GET MONTHLY GROCERY RECORDS
exports.getMonthlyGrocery = async (req, res) => {
    try {
        const page = Math.max(parseInt(req.query.page) || 1, 1);
        const limit = Math.min(
            Math.max(parseInt(req.query.limit) || 20, 1),
            100
        );
        const offset = (page - 1) * limit;

        const { where, values } = buildFilters(req.query);

        const countResult = await pool.query(
            `SELECT COUNT(*) AS total
             FROM monthly_grocery mg
             INNER JOIN beneficiaries b
                ON b.id = mg.beneficiary_id
             ${where}`,
            values
        );

        const total = Number(countResult.rows[0].total);

        const result = await pool.query(
            `SELECT
                mg.id,
                mg.beneficiary_id,
                mg.source_serial,
                mg.ref_no,
                mg.month_number,
                mg.year,
                mg.remarks,
                mg.created_at,
                mg.updated_at,

                b.beneficiary_code,
                b.full_name,
                b.father_name,
                b.address,
                b.cnic,
                b.phone,
                b.whatsapp_number

             FROM monthly_grocery mg
             INNER JOIN beneficiaries b
                ON b.id = mg.beneficiary_id

             ${where}

             ORDER BY mg.id DESC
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
        console.error("Get Monthly Grocery Error:", error);

        res.status(400).json({
            success: false,
            message: error.message || "Monthly Grocery records load nahi ho sake.",
        });
    }
};

// MONTHLY GROCERY DASHBOARD STATS
exports.getMonthlyGroceryStats = async (req, res) => {
    try {
        const { where, values } = buildFilters(req.query);

        const result = await pool.query(
            `SELECT
                COUNT(*)::INTEGER AS total_records,
                COUNT(*) FILTER (
                    WHERE mg.remarks = 'Approved'
                )::INTEGER AS approved,
                COUNT(*) FILTER (
                    WHERE mg.remarks = 'Rejected'
                )::INTEGER AS rejected,
                COUNT(*) FILTER (
                    WHERE mg.remarks = 'Hold'
                )::INTEGER AS hold
             FROM monthly_grocery mg
             INNER JOIN beneficiaries b
                ON b.id = mg.beneficiary_id
             ${where}`,
            values
        );

        res.json({
            success: true,
            data: result.rows[0],
        });
    } catch (error) {
        console.error("Monthly Grocery Stats Error:", error);

        res.status(400).json({
            success: false,
            message: error.message || "Statistics load nahi ho sake.",
        });
    }
};

// GET SINGLE RECORD
exports.getMonthlyGroceryById = async (req, res) => {
    try {
        if (!validId(req.params.id)) {
            return res.status(400).json({
                success: false,
                message: "Invalid record ID.",
            });
        }

        const result = await pool.query(
            `SELECT
                mg.*,
                b.beneficiary_code,
                b.full_name,
                b.father_name,
                b.address,
                b.cnic,
                b.phone,
                b.whatsapp_number
             FROM monthly_grocery mg
             INNER JOIN beneficiaries b
                ON b.id = mg.beneficiary_id
             WHERE mg.id = $1`,
            [req.params.id]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                success: false,
                message: "Monthly Grocery record nahi mila.",
            });
        }

        res.json({
            success: true,
            data: result.rows[0],
        });
    } catch (error) {
        console.error("Get Monthly Grocery Record Error:", error);

        res.status(500).json({
            success: false,
            message: "Record load nahi ho saka.",
        });
    }
};

// CREATE MONTHLY GROCERY RECORD
exports.createMonthlyGrocery = async (req, res) => {
    try {
        const {
            beneficiary_id,
            source_serial,
            ref_no,
            month_number,
            year,
            remarks = "Approved",
        } = req.body;

        if (!validId(beneficiary_id)) {
            return res.status(400).json({
                success: false,
                message: "Valid beneficiary select karna zaroori hai.",
            });
        }

        if (!validMonth(month_number) || !validYear(year)) {
            return res.status(400).json({
                success: false,
                message: "Valid month aur year select karein.",
            });
        }

        if (!VALID_STATUSES.includes(remarks)) {
            return res.status(400).json({
                success: false,
                message: "Invalid status.",
            });
        }

        const beneficiary = await pool.query(
            "SELECT id FROM beneficiaries WHERE id = $1",
            [beneficiary_id]
        );

        if (!beneficiary.rows.length) {
            return res.status(404).json({
                success: false,
                message: "Selected beneficiary nahi mila.",
            });
        }

        const result = await pool.query(
            `INSERT INTO monthly_grocery (
                beneficiary_id,
                source_serial,
                ref_no,
                month_number,
                year,
                remarks
            )
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING *`,
            [
                beneficiary_id,
                source_serial || null,
                ref_no || null,
                Number(month_number),
                Number(year),
                remarks,
            ]
        );

        res.status(201).json({
            success: true,
            message: "Monthly Grocery record successfully add ho gaya.",
            data: result.rows[0],
        });
    } catch (error) {
        console.error("Create Monthly Grocery Error:", error);

        if (error.code === "23505") {
            return res.status(409).json({
                success: false,
                message: "Ye beneficiary is month aur year ki list mein pehle se mojood hai.",
            });
        }

        if (error.code === "23503") {
            return res.status(400).json({
                success: false,
                message: "Selected beneficiary valid nahi hai.",
            });
        }

        res.status(500).json({
            success: false,
            message: "Monthly Grocery record create nahi ho saka.",
        });
    }
};

// UPDATE MONTHLY GROCERY RECORD
exports.updateMonthlyGrocery = async (req, res) => {
    try {
        if (!validId(req.params.id)) {
            return res.status(400).json({
                success: false,
                message: "Invalid record ID.",
            });
        }

        const {
            beneficiary_id,
            source_serial,
            ref_no,
            month_number,
            year,
            remarks,
        } = req.body;

        if (!validId(beneficiary_id)) {
            return res.status(400).json({
                success: false,
                message: "Valid beneficiary select karein.",
            });
        }

        if (!validMonth(month_number) || !validYear(year)) {
            return res.status(400).json({
                success: false,
                message: "Valid month aur year select karein.",
            });
        }

        if (!VALID_STATUSES.includes(remarks)) {
            return res.status(400).json({
                success: false,
                message: "Invalid status.",
            });
        }

        const result = await pool.query(
            `UPDATE monthly_grocery SET
                beneficiary_id = $1,
                source_serial = $2,
                ref_no = $3,
                month_number = $4,
                year = $5,
                remarks = $6,
                updated_at = CURRENT_TIMESTAMP
             WHERE id = $7
             RETURNING *`,
            [
                beneficiary_id,
                source_serial || null,
                ref_no || null,
                Number(month_number),
                Number(year),
                remarks,
                req.params.id,
            ]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                success: false,
                message: "Monthly Grocery record nahi mila.",
            });
        }

        res.json({
            success: true,
            message: "Monthly Grocery record update ho gaya.",
            data: result.rows[0],
        });
    } catch (error) {
        console.error("Update Monthly Grocery Error:", error);

        if (error.code === "23505") {
            return res.status(409).json({
                success: false,
                message: "Is beneficiary ki is month/year mein entry pehle se mojood hai.",
            });
        }

        res.status(500).json({
            success: false,
            message: "Monthly Grocery record update nahi ho saka.",
        });
    }
};

// DELETE MONTHLY GROCERY RECORD
exports.deleteMonthlyGrocery = async (req, res) => {
    try {
        if (!validId(req.params.id)) {
            return res.status(400).json({
                success: false,
                message: "Invalid record ID.",
            });
        }

        const result = await pool.query(
            `DELETE FROM monthly_grocery
             WHERE id = $1
             RETURNING id`,
            [req.params.id]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                success: false,
                message: "Monthly Grocery record nahi mila.",
            });
        }

        res.json({
            success: true,
            message: "Monthly Grocery record delete ho gaya.",
        });
    } catch (error) {
        console.error("Delete Monthly Grocery Error:", error);

        res.status(500).json({
            success: false,
            message: "Record delete nahi ho saka.",
        });
    }
};
