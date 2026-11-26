
require("dotenv").config();

const pool = require("../config/db");

const normalizeCNIC = (value) =>
    String(value || "").replace(/\D/g, "");

async function findBeneficiaryByCNIC(db, cnic) {
    const normalized = normalizeCNIC(cnic);

    if (normalized.length !== 13) return null;

    const result = await db.query(
        `SELECT *
         FROM beneficiaries
         WHERE REGEXP_REPLACE(COALESCE(cnic, ''), '[^0-9]', '', 'g') = $1
         LIMIT 2`,
        [normalized]
    );

    if (result.rows.length > 1) {
        throw new Error(
            `Multiple beneficiaries found for CNIC ${normalized}. Please check existing records.`
        );
    }

    return result.rows[0] || null;
}

async function createBeneficiary(db, application) {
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
            application.phone || null
        ]
    );

    const beneficiaryId = result.rows[0].id;

    const beneficiaryCode =
        `BEN-${String(beneficiaryId).padStart(6, "0")}`;

    await db.query(
        `UPDATE beneficiaries
         SET beneficiary_code = $1
         WHERE id = $2`,
        [beneficiaryCode, beneficiaryId]
    );

    return beneficiaryId;
}

async function linkApprovedBeneficiaries() {
    let db;
    let transactionStarted = false;

    let created = 0;
    let linked = 0;

    try {
        console.log("Starting approved applications beneficiary linking...");

        db = await pool.connect();

        await db.query("BEGIN");
        transactionStarted = true;

        const applications = await db.query(
            `SELECT *
             FROM applications
             WHERE application_status = 'Approved'
             AND beneficiary_id IS NULL
             ORDER BY id ASC
             FOR UPDATE`
        );

        console.log(
            `Approved unlinked applications found: ${applications.rows.length}`
        );

        for (const application of applications.rows) {
            let beneficiary = await findBeneficiaryByCNIC(
                db,
                application.cnic
            );

            let beneficiaryId;

            if (beneficiary) {
                beneficiaryId = beneficiary.id;
                linked++;
            } else {
                beneficiaryId = await createBeneficiary(
                    db,
                    application
                );
                created++;
            }

            await db.query(
                `UPDATE applications
                 SET beneficiary_id = $1,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2`,
                [beneficiaryId, application.id]
            );
        }

        await db.query("COMMIT");
        transactionStarted = false;

        console.log("--------------------------------");
        console.log("BENEFICIARY LINKING SUCCESSFUL");
        console.log(`Applications processed: ${applications.rows.length}`);
        console.log(`New beneficiaries created: ${created}`);
        console.log(`Existing beneficiaries linked: ${linked}`);
        console.log("Pending applications untouched.");
        console.log("Rejected applications untouched.");
        console.log("--------------------------------");

    } catch (error) {
        if (db && transactionStarted) {
            try {
                await db.query("ROLLBACK");
                console.log("Transaction rolled back.");
            } catch (rollbackError) {
                console.error("Rollback error:", rollbackError);
            }
        }

        console.error("BENEFICIARY LINKING FAILED:");
        console.error(error);

        process.exitCode = 1;

    } finally {
        if (db) db.release();

        await pool.end().catch(error => {
            console.error("Pool close error:", error);
        });
    }
}

linkApprovedBeneficiaries();
