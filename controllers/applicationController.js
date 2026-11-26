
const pool = require("../config/db");

const APPLICATION_STATUSES = ["Pending", "Approved", "Rejected"];
const TASK_STATUSES = ["Pending", "Complete", "Hold"];

const normalizeCNIC = (value) =>
    String(value || "").replace(/\D/g, "");

const parseAmount = (value) => {
    if (value === undefined || value === null || value === "") {
        return null;
    }

    const amount = Number(value);

    if (!Number.isFinite(amount) || amount < 0) {
        const error = new Error("Valid assistance amount enter karein.");
        error.statusCode = 400;
        throw error;
    }

    return amount;
};

const findBeneficiaryByCNIC = async (db, cnic) => {
    const normalized = normalizeCNIC(cnic);

    if (normalized.length !== 13) return null;

    const result = await db.query(
        `SELECT * FROM beneficiaries
         WHERE REGEXP_REPLACE(COALESCE(cnic, ''), '[^0-9]', '', 'g') = $1
         LIMIT 2`,
        [normalized]
    );

    if (result.rows.length > 1) {
        const error = new Error(
            "Is CNIC par multiple beneficiaries mil rahe hain. Pehle records check karein."
        );
        error.statusCode = 409;
        throw error;
    }

    return result.rows[0] || null;
};

const createBeneficiaryFromApplication = async (db, application) => {
    const existing = await findBeneficiaryByCNIC(db, application.cnic);

    if (existing) return existing.id;

    const result = await db.query(
        `INSERT INTO beneficiaries
        (full_name, father_name, address, cnic, phone)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id`,
        [
            application.applicant_name,
            application.guardian_name || null,
            application.address || null,
            application.cnic || null,
            application.phone || null,
        ]
    );

    const beneficiaryId = result.rows[0].id;
    const beneficiaryCode = `BEN-${String(beneficiaryId).padStart(6, "0")}`;

    await db.query(
        `UPDATE beneficiaries
         SET beneficiary_code = $1
         WHERE id = $2`,
        [beneficiaryCode, beneficiaryId]
    );

    return beneficiaryId;
};

// GET ALL APPLICATIONS + SEARCH + PAGINATION
exports.getApplications = async (req, res) => {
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
                WHERE application_no ILIKE $1
                OR applicant_name ILIKE $1
                OR guardian_name ILIKE $1
                OR cnic ILIKE $1
                OR phone ILIKE $1
                OR case_type ILIKE $1
                OR application_status ILIKE $1
            `;
        }

        const countResult = await pool.query(
            `SELECT COUNT(*) FROM applications ${where}`,
            values
        );

        const total = Number(countResult.rows[0].count);

        const dataResult = await pool.query(
            `SELECT * FROM applications
             ${where}
             ORDER BY created_at DESC, id DESC
             LIMIT $${values.length + 1}
             OFFSET $${values.length + 2}`,
            [...values, limit, offset]
        );

        res.json({
            success: true,
            data: dataResult.rows,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit),
            },
        });
    } catch (error) {
        console.error("Get Applications Error:", error);
        res.status(500).json({
            success: false,
            message: "Applications load nahi ho sakin.",
        });
    }
};

// GET SINGLE APPLICATION
exports.getApplicationById = async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT * FROM applications WHERE id = $1",
            [req.params.id]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                success: false,
                message: "Application nahi mili.",
            });
        }

        res.json({ success: true, data: result.rows[0] });
    } catch (error) {
        console.error("Get Application Error:", error);
        res.status(500).json({
            success: false,
            message: "Application load nahi ho saki.",
        });
    }
};

// CREATE APPLICATION
exports.createApplication = async (req, res) => {
    const db = await pool.connect();

    try {
        const {
            receiving_date,
            applicant_name,
            guardian_name,
            cnic,
            phone,
            address,
            approval_date,
            case_type,
            description,
            delivery_date,
            application_status = "Pending",
            task_status = "Pending",
            remarks,
            attachment,
        } = req.body;

        const amount = parseAmount(req.body.amount);

        if (!receiving_date || !applicant_name?.trim()) {
            return res.status(400).json({
                success: false,
                message: "Receiving date aur applicant name zaroori hain.",
            });
        }

        if (!APPLICATION_STATUSES.includes(application_status)) {
            return res.status(400).json({
                success: false,
                message: "Invalid application status.",
            });
        }

        if (!TASK_STATUSES.includes(task_status)) {
            return res.status(400).json({
                success: false,
                message: "Invalid task status.",
            });
        }

        await db.query("BEGIN");

        const year = new Date(receiving_date).getFullYear();

        await db.query(
            `INSERT INTO application_counters (year, last_number)
             VALUES ($1, 0)
             ON CONFLICT (year) DO NOTHING`,
            [year]
        );

        const counter = await db.query(
            `UPDATE application_counters
             SET last_number = last_number + 1
             WHERE year = $1
             RETURNING last_number`,
            [year]
        );

        const applicationNo =
            `APP-${year}-${String(counter.rows[0].last_number).padStart(3, "0")}`;

        // Existing beneficiary ko CNIC se find karo.
        let beneficiary = await findBeneficiaryByCNIC(db, cnic);
        let beneficiaryId = beneficiary?.id || null;

        const applicationData = {
            applicant_name: applicant_name.trim(),
            guardian_name,
            cnic,
            phone,
            address,
        };

        // New approved application ho to beneficiary create karo.
        if (application_status === "Approved" && !beneficiaryId) {
            beneficiaryId = await createBeneficiaryFromApplication(
                db,
                applicationData
            );
        }

        const result = await db.query(
            `INSERT INTO applications (
                application_no,
                receiving_date,
                applicant_name,
                guardian_name,
                cnic,
                phone,
                address,
                approval_date,
                case_type,
                description,
                amount,
                delivery_date,
                application_status,
                task_status,
                remarks,
                attachment,
                beneficiary_id
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8,
                $9, $10, $11, $12, $13, $14, $15, $16, $17
            )
            RETURNING *`,
            [
                applicationNo,
                receiving_date,
                applicant_name.trim(),
                guardian_name || null,
                cnic || null,
                phone || null,
                address || null,
                approval_date || null,
                case_type || null,
                description || null,
                amount,
                delivery_date || null,
                application_status,
                task_status,
                remarks || null,
                attachment || null,
                beneficiaryId,
            ]
        );

        await db.query("COMMIT");

        res.status(201).json({
            success: true,
            message: "Application successfully create ho gayi.",
            data: result.rows[0],
        });
    } catch (error) {
        await db.query("ROLLBACK");
        console.error("Create Application Error:", error);

        res.status(error.statusCode || 500).json({
            success: false,
            message: error.code === "23505"
                ? "Is CNIC ka beneficiary pehle se maujood hai."
                : error.message || "Application create nahi ho saki.",
        });
    } finally {
        db.release();
    }
};

// UPDATE APPLICATION + BENEFICIARY LINKING
exports.updateApplication = async (req, res) => {
    const db = await pool.connect();

    try {
        const { id } = req.params;

        await db.query("BEGIN");

        const oldResult = await db.query(
            "SELECT * FROM applications WHERE id = $1 FOR UPDATE",
            [id]
        );

        if (!oldResult.rows.length) {
            await db.query("ROLLBACK");
            return res.status(404).json({
                success: false,
                message: "Application nahi mili.",
            });
        }

        const old = oldResult.rows[0];
        const body = req.body;

        const application = {
            receiving_date: body.receiving_date ?? old.receiving_date,
            applicant_name: body.applicant_name ?? old.applicant_name,
            guardian_name: body.guardian_name ?? old.guardian_name,
            cnic: body.cnic ?? old.cnic,
            phone: body.phone ?? old.phone,
            address: body.address ?? old.address,
            approval_date: body.approval_date ?? old.approval_date,
            case_type: body.case_type ?? old.case_type,
            description: body.description ?? old.description,
            amount: body.amount !== undefined
                ? parseAmount(body.amount)
                : old.amount,
            delivery_date: body.delivery_date ?? old.delivery_date,
            application_status: body.application_status ?? old.application_status,
            task_status: body.task_status ?? old.task_status,
            remarks: body.remarks ?? old.remarks,
            attachment: body.attachment ?? old.attachment,
        };

        if (!APPLICATION_STATUSES.includes(application.application_status)) {
            await db.query("ROLLBACK");
            return res.status(400).json({
                success: false,
                message: "Invalid application status.",
            });
        }

        if (!TASK_STATUSES.includes(application.task_status)) {
            await db.query("ROLLBACK");
            return res.status(400).json({
                success: false,
                message: "Invalid task status.",
            });
        }

        // Existing link ko change nahi karna.
        let beneficiaryId = old.beneficiary_id;

        // Unlinked application ko existing CNIC beneficiary se link karo.
        if (!beneficiaryId) {
            const beneficiary = await findBeneficiaryByCNIC(
                db,
                application.cnic
            );
            beneficiaryId = beneficiary?.id || null;
        }

        // Approved hone par beneficiary lazmi create/link hoga.
        if (application.application_status === "Approved" && !beneficiaryId) {
            beneficiaryId = await createBeneficiaryFromApplication(
                db,
                application
            );
        }

        const result = await db.query(
            `UPDATE applications SET
                receiving_date = $1,
                applicant_name = $2,
                guardian_name = $3,
                cnic = $4,
                phone = $5,
                address = $6,
                approval_date = $7,
                case_type = $8,
                description = $9,
                amount = $10,
                delivery_date = $11,
                application_status = $12,
                task_status = $13,
                remarks = $14,
                attachment = $15,
                beneficiary_id = $16,
                updated_at = CURRENT_TIMESTAMP
             WHERE id = $17
             RETURNING *`,
            [
                application.receiving_date,
                application.applicant_name,
                application.guardian_name,
                application.cnic,
                application.phone,
                application.address,
                application.approval_date,
                application.case_type,
                application.description,
                application.amount,
                application.delivery_date,
                application.application_status,
                application.task_status,
                application.remarks,
                application.attachment,
                beneficiaryId,
                id,
            ]
        );

        await db.query("COMMIT");

        res.json({
            success: true,
            message: "Application successfully update ho gayi.",
            data: result.rows[0],
        });
    } catch (error) {
        await db.query("ROLLBACK");
        console.error("Update Application Error:", error);

        res.status(error.statusCode || 500).json({
            success: false,
            message: error.code === "23505"
                ? "Is CNIC ka beneficiary pehle se maujood hai."
                : error.message || "Application update nahi ho saki.",
        });
    } finally {
        db.release();
    }
};

// DELETE APPLICATION
exports.deleteApplication = async (req, res) => {
    try {
        const result = await pool.query(
            "DELETE FROM applications WHERE id = $1 RETURNING id",
            [req.params.id]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                success: false,
                message: "Application nahi mili.",
            });
        }

        res.json({
            success: true,
            message: "Application delete ho gayi.",
        });
    } catch (error) {
        console.error("Delete Application Error:", error);
        res.status(500).json({
            success: false,
            message: "Application delete nahi ho saki.",
        });
    }
};
