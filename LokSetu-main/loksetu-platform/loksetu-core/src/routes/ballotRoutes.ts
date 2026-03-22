import { Router } from 'express';
import pool from '../config/db';
import jwt from 'jsonwebtoken';
import axios from 'axios';
import crypto from 'crypto';
import { analyzeVoteEvent } from '../services/fraudDetection';
import { analyticsService } from '../services/analyticsService';

const router = Router();
const JWT_SECRET = process.env.JWT_SECRET || 'LokSetu_super_secret_key';

// 🔗 Point this to your server-core Fabric Gateway
const LEDGER_URL = 'http://localhost:3000/cast-vote'; 

// 🆔 CONSTANTS
const CURRENT_ELECTION_ID = "LOKSETU_LS_2026"; 
const BOOTH_ID = "LOKSETU_WEB_REMOTE";

const DELHI_LOK_SABHA_MAP: Record<string, string> = {
  'Narela': 'North West Delhi', 'Burari': 'North East Delhi', 'Timarpur': 'Chandni Chowk', 'Adarsh Nagar': 'North West Delhi', 'Badli': 'North West Delhi',
  'Rithala': 'North West Delhi', 'Bawana': 'North West Delhi', 'Mundka': 'North West Delhi', 'Kirari': 'North West Delhi', 'Sultanpur Majra': 'North West Delhi',
  'Nangloi Jat': 'North West Delhi', 'Mangol Puri': 'North West Delhi', 'Rohini': 'North West Delhi', 'Shalimar Bagh': 'North West Delhi', 'Shakur Basti': 'North West Delhi',
  'Tri Nagar': 'North West Delhi', 'Wazirpur': 'Chandni Chowk', 'Model Town': 'Chandni Chowk', 'Sadar Bazar': 'Chandni Chowk', 'Chandni Chowk': 'Chandni Chowk',
  'Matia Mahal': 'Chandni Chowk', 'Ballimaran': 'Chandni Chowk', 'Karol Bagh': 'New Delhi', 'Patel Nagar': 'New Delhi', 'Moti Nagar': 'New Delhi',
  'Madipur': 'West Delhi', 'Rajouri Garden': 'West Delhi', 'Hari Nagar': 'West Delhi', 'Tilak Nagar': 'West Delhi', 'Janakpuri': 'West Delhi',
  'Vikaspuri': 'West Delhi', 'Uttam Nagar': 'West Delhi', 'Dwarka': 'West Delhi', 'Matiala': 'West Delhi', 'Najafgarh': 'West Delhi',
  'Bijwasan': 'South Delhi', 'Palam': 'South Delhi', 'Delhi Cantt': 'New Delhi', 'Rajinder Nagar': 'New Delhi', 'New Delhi': 'New Delhi',
  'Jangpura': 'New Delhi', 'Kasturba Nagar': 'New Delhi', 'Malviya Nagar': 'South Delhi', 'R K Puram': 'South Delhi', 'Mehrauli': 'South Delhi',
  'Chhatarpur': 'South Delhi', 'Deoli': 'South Delhi', 'Ambedkar Nagar': 'South Delhi', 'Sangam Vihar': 'South Delhi', 'Greater Kailash': 'New Delhi',
  'Kalkaji': 'South Delhi', 'Tughlakabad': 'South Delhi', 'Badarpur': 'South Delhi', 'Okhla': 'East Delhi', 'Trilokpuri': 'East Delhi',
  'Kondli': 'East Delhi', 'Patparganj': 'East Delhi', 'Laxmi Nagar': 'East Delhi', 'Vishwas Nagar': 'East Delhi', 'Krishna Nagar': 'East Delhi',
  'Gandhi Nagar': 'East Delhi', 'Shahdara': 'East Delhi', 'Seemapuri': 'North East Delhi', 'Rohtas Nagar': 'North East Delhi', 'Seelampur': 'North East Delhi',
  'Ghonda': 'North East Delhi', 'Babarpur': 'North East Delhi', 'Gokalpur': 'North East Delhi', 'Mustafabad': 'North East Delhi', 'Karawal Nagar': 'North East Delhi',
};

function getDefaultWardFromConstituency(constituencyName: string): string {
  const keys = Object.keys(DELHI_LOK_SABHA_MAP);
  const index = Math.max(0, keys.indexOf(constituencyName));
  const wardNumber = ((index * 3) % 250) + 1;
  return `Ward ${String(wardNumber).padStart(3, '0')}`;
}

async function getActiveElection(stateId: number) {
  const result = await pool.query(
    `
      SELECT id, election_type, name, status
      FROM elections
      WHERE status = 'active' AND state_id = $1
      ORDER BY updated_at DESC, created_at DESC
      LIMIT 1
    `,
    [stateId]
  );
  return result.rows[0] || null;
}

async function getVoterScopeMeta(epicId: string, constituencyName: string) {
  const reqResult = await pool.query(
    `
      SELECT lok_sabha_name, mcd_ward
      FROM registration_requests
      WHERE epic_id = $1 AND status = 'approved'
      ORDER BY reviewed_at DESC NULLS LAST, submitted_at DESC
      LIMIT 1
    `,
    [epicId]
  );

  const row = reqResult.rows[0] || {};
  const derivedLokSabha = row.lok_sabha_name || DELHI_LOK_SABHA_MAP[constituencyName] || 'New Delhi';
  const derivedWard = row.mcd_ward || getDefaultWardFromConstituency(constituencyName);

  return {
    lokSabhaName: derivedLokSabha,
    mcdWard: derivedWard,
  };
}

// --- MIDDLEWARE ---
const authenticateToken = (req: any, res: any, next: any) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) return res.status(401).json({ message: "Access Denied" });

  jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
    if (err) return res.status(403).json({ message: "Invalid Token" });
    
    // ⚠️ SCHEMA MAPPING: Ensure the user object matches the 'voters' table columns
    req.user = user; 
    next();
  });
};

// --- FETCH BALLOT ---
router.get('/', authenticateToken, async (req: any, res: any) => {
  try {
    // Always resolve voter from DB for latest constituency mapping
    const voterResult = await pool.query(
      `
        SELECT v.id, v.epic_id, v.home_constituency_id, cons.name AS constituency_name, s.id AS state_id, s.name AS state_name
        FROM voters v
        LEFT JOIN constituencies cons ON v.home_constituency_id = cons.id
        LEFT JOIN states s ON cons.state_id = s.id
        WHERE v.id = $1
        LIMIT 1
      `,
      [req.user.id]
    );

    if (voterResult.rows.length === 0) {
      return res.status(404).json({ message: 'Voter not found' });
    }

    let voter = voterResult.rows[0];
    let constituencyId = voter.home_constituency_id;

    // Backfill missing constituency to a known Delhi constituency for legacy rows.
    if (!constituencyId) {
      const fallbackRes = await pool.query(
        `
          SELECT c.id, c.name AS constituency_name, s.id AS state_id, s.name AS state_name
          FROM constituencies c
          JOIN states s ON s.id = c.state_id
          WHERE s.code = 'DL'
          ORDER BY CASE WHEN c.name = 'New Delhi' THEN 0 ELSE 1 END, c.id
          LIMIT 1
        `
      );

      if (fallbackRes.rows.length > 0) {
        const fallback = fallbackRes.rows[0];
        constituencyId = fallback.id;
        await pool.query('UPDATE voters SET home_constituency_id = $1 WHERE id = $2', [constituencyId, voter.id]);
        voter = {
          ...voter,
          home_constituency_id: fallback.id,
          constituency_name: fallback.constituency_name,
          state_id: fallback.state_id,
          state_name: fallback.state_name,
        };
      }
    }

    if (!constituencyId) {
      return res.status(400).json({ message: 'Invalid voter data: no home constituency assigned.' });
    }

    const activeElection = voter.state_id ? await getActiveElection(voter.state_id) : null;
    const scopeMeta = await getVoterScopeMeta(voter.epic_id, voter.constituency_name || 'New Delhi');

    let candidates: any[] = [];

    if (activeElection) {
      if (activeElection.election_type === 'VS') {
        const result = await pool.query(
          `
            SELECT c.id, c.name, c.party, c.symbol_url
            FROM candidates c
            WHERE c.election_id = $1
              AND c.scope_type = 'VS'
              AND c.scope_value = $2
            ORDER BY c.id
          `,
          [activeElection.id, voter.constituency_name]
        );
        candidates = result.rows;
      } else if (activeElection.election_type === 'LS') {
        const result = await pool.query(
          `
            SELECT c.id, c.name, c.party, c.symbol_url
            FROM candidates c
            WHERE c.election_id = $1
              AND c.scope_type = 'LS'
              AND c.scope_value = $2
            ORDER BY c.id
          `,
          [activeElection.id, scopeMeta.lokSabhaName]
        );
        candidates = result.rows;
      } else if (activeElection.election_type === 'MCD') {
        const result = await pool.query(
          `
            SELECT c.id, c.name, c.party, c.symbol_url
            FROM candidates c
            WHERE c.election_id = $1
              AND c.scope_type = 'MCD'
              AND c.scope_value = $2
            ORDER BY c.id
          `,
          [activeElection.id, scopeMeta.mcdWard]
        );
        candidates = result.rows;
      }
    }

    // Legacy fallback if no active election or no generated candidates
    if (candidates.length === 0) {
      const legacy = await pool.query(
        `
          SELECT c.id, c.name, c.party, c.symbol_url
          FROM candidates c
          WHERE c.constituency_id = $1
            AND c.election_id IS NULL
          ORDER BY c.id
        `,
        [constituencyId]
      );
      candidates = legacy.rows;
    }

    res.json({
      constituency: voter.constituency_name || 'Unknown',
      state: voter.state_name || 'Unknown',
      election: activeElection ? { id: activeElection.id, type: activeElection.election_type, name: activeElection.name } : null,
      candidates,
    });
  } catch (err) {
    console.error("Ballot Fetch Error:", err);
    res.status(500).json({ message: "Failed to fetch ballot" });
  }
});

// --- CAST VOTE (UPGRADED) ---
router.post('/cast', authenticateToken, async (req: any, res: any) => {
  try {
    const { candidate_id } = req.body;
    const user = req.user; // Contains { id, epic_id, home_constituency_id, ... }

    console.log(`\n🗳️ Vote Request from: ${user.epic_id}`);

    // --- STEP 1: LOCAL DB VALIDATION (FAIL FAST) ---
    // Schema Check: 'has_voted' column in 'voters' table
    const voterCheck = await pool.query(
      'SELECT has_voted FROM voters WHERE id = $1', 
      [user.id]
    );

    if (voterCheck.rows.length === 0) return res.status(404).json({ message: "Voter not found" });
    if (voterCheck.rows[0].has_voted) return res.status(403).json({ message: "Access Denied: Already Voted (Local DB)" });

    // --- STEP 2: GET CANDIDATE + ACTIVE ELECTION METADATA ---
    const voterMetaRes = await pool.query(
      `
        SELECT v.epic_id, cons.name AS constituency_name, s.id AS state_id, s.name AS state_name
        FROM voters v
        LEFT JOIN constituencies cons ON cons.id = v.home_constituency_id
        LEFT JOIN states s ON s.id = cons.state_id
        WHERE v.id = $1
        LIMIT 1
      `,
      [user.id]
    );

    const voterMeta = voterMetaRes.rows[0] || {};
    const activeElection = voterMeta.state_id ? await getActiveElection(voterMeta.state_id) : null;

    const candidateQuery = `
      SELECT c.id, c.election_id, c.scope_type, c.scope_value, s.name as state
      FROM candidates c 
      LEFT JOIN constituencies cons ON c.constituency_id = cons.id 
      LEFT JOIN states s ON cons.state_id = s.id
      WHERE c.id = $1
      LIMIT 1
    `;
    const candidateResult = await pool.query(candidateQuery, [candidate_id]);
    
    if (candidateResult.rows.length === 0) {
        return res.status(400).json({ message: "Invalid Candidate ID" });
    }

    const candidateRow = candidateResult.rows[0];
    const candidateState = candidateRow.state || voterMeta.state_name || 'Delhi';

    if (activeElection) {
      if (candidateRow.election_id !== activeElection.id) {
        return res.status(400).json({ message: 'Candidate does not belong to active election.' });
      }

      const scopeMeta = await getVoterScopeMeta(user.epic_id, voterMeta.constituency_name || 'New Delhi');
      const expectedScope = activeElection.election_type === 'VS'
        ? (voterMeta.constituency_name || 'New Delhi')
        : activeElection.election_type === 'LS'
          ? scopeMeta.lokSabhaName
          : scopeMeta.mcdWard;

      if (candidateRow.scope_value !== expectedScope) {
        return res.status(403).json({ message: 'Candidate is not valid for your election constituency.' });
      }
    }

    // --- STEP 3: SUBMIT TO BLOCKCHAIN GATEWAY (NON-BLOCKING) ---
    console.log(`🔗 Submitting to Blockchain...`);
    console.log(`   Election: ${activeElection?.id || CURRENT_ELECTION_ID}`);
    console.log(`   State Match: Voter(Constituency ${user.home_constituency_id}) -> Candidate(${candidateState})`);

    let txId: string;
    let blockchainSynced = false;

    try {
      const ledgerResponse = await axios.post(LEDGER_URL, {
        electionId: activeElection?.id || CURRENT_ELECTION_ID,
        voterID: user.epic_id,
        candidateID: candidate_id,
        candidateState: candidateState,
        boothLocation: BOOTH_ID
      }, { timeout: 10000 });

      txId = ledgerResponse.data.txId;
      blockchainSynced = true;
      console.log(`✅ Blockchain confirmed TX: ${txId}`);

    } catch (error: any) {
      const ledgerError = error.response?.data?.error || error.message;

      // Critical blockchain rejections — these MUST block the vote
      if (error.response?.status && error.response.status < 500) {
        if (ledgerError.includes("Vote Token")) {
          return res.status(403).json({ message: "Voting Token Missing or Invalid. Please Re-login." });
        }
        if (ledgerError.includes("Double Voting")) {
          return res.status(409).json({ message: "CRITICAL: Double Voting Detected on Ledger!" });
        }
      }

      // Gateway offline or server error — fallback to PostgreSQL
      txId = `local-${crypto.randomUUID()}`;
      console.warn(`⚠️  Blockchain unavailable (${ledgerError}) — falling back to PostgreSQL`);
      console.log(`   Local TX hash: ${txId} | blockchain_status: pending`);
      analyticsService.log('WARN', 'ballot', `Blockchain offline — vote stored locally for ${user.epic_id}`, { txId, error: ledgerError });
    }

    // --- STEP 4: UPDATE LOCAL DB ---
    // Record vote: set has_voted and track which candidate was chosen
    await pool.query(
      'UPDATE voters SET has_voted = true, voted_for_candidate_id = $2, voted_at = NOW() WHERE id = $1',
      [user.id, candidate_id]
    );

    if (activeElection?.id) {
      await pool.query(
        `
          UPDATE election_metrics
          SET
            votes_cast = votes_cast + 1,
            pending_votes = GREATEST(total_registered_voters - (votes_cast + 1), 0),
            turnout_percentage = CASE
              WHEN total_registered_voters > 0 THEN ROUND(((votes_cast + 1)::decimal / total_registered_voters::decimal) * 100, 2)
              ELSE 0
            END,
            updated_at = NOW()
          WHERE election_id = $1
        `,
        [activeElection.id]
      );
    }

    // Store transaction in database with blockchain status
    analyticsService.storeVoteTransaction({
      voterEpicId: user.epic_id,
      candidateId: candidate_id,
      txHash: txId,
      boothLocation: BOOTH_ID,
      ipAddress: req.ip || req.headers['x-forwarded-for'] as string,
      blockchainStatus: blockchainSynced ? 'confirmed' : 'pending',
    }).catch(() => {});

    // --- STEP 5: FRAUD ANALYSIS ---
    const fraudAlerts = analyzeVoteEvent({
      voterID: user.epic_id,
      candidateID: candidate_id,
      timestamp: new Date(),
      ip: req.ip || req.headers['x-forwarded-for'] as string,
      userAgent: req.headers['user-agent'] as string,
      sessionDuration: req.body.sessionDuration,
      behavioral: req.body.behavioral,
    });
    if (fraudAlerts.length > 0) {
      console.log(`[FRAUD] Alerts for ${user.epic_id}:`, fraudAlerts.map(a => `${a.type}(${a.severity})`).join(', '));
      // Persist fraud alerts to DB
      for (const alert of fraudAlerts) {
        analyticsService.storeFraudAlert({
          alertId: alert.id,
          voterId: alert.voterID,
          type: alert.type,
          severity: alert.severity,
          score: alert.score,
          details: alert.details,
          ip: req.ip || req.headers['x-forwarded-for'] as string,
          userAgent: req.headers['user-agent'] as string,
        }).catch(() => {});
      }
    }

    console.log(`✅ Vote Committed! TX: ${txId} | Blockchain: ${blockchainSynced ? 'confirmed' : 'pending'}`);
    analyticsService.log('INFO', 'ballot', `Vote committed for ${user.epic_id} → candidate ${candidate_id}`, { txId, booth: BOOTH_ID, blockchainSynced });

    res.json({
      success: true,
      message: blockchainSynced ? "Vote Recorded on LokSetu Ledger" : "Vote Recorded — Blockchain sync pending",
      transactionId: txId,
      blockchainSynced,
      timestamp: new Date().toISOString()
    });

  } catch (err: any) {
    console.error("Voting System Error:", err);
    analyticsService.log('ERROR', 'ballot', `Vote casting failed: ${err.message}`, { voter: req.user?.epic_id });
    res.status(500).json({ message: "Internal Server Error" });
  }
});

export default router;