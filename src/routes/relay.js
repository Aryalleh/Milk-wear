// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// رلهٔ Mava: وضعیت و روشن/خاموش (فقط مدیر)
import { Router } from 'express';
import { requireRole } from '../auth.js';
import { wrap } from '../util.js';
import { relayStatus, saveRelay } from '../relay.js';

const router = Router();
router.use(requireRole('admin'));
router.get('/', wrap(async (req, res) => res.json(await relayStatus())));
router.put('/', wrap(async (req, res) => { await saveRelay(req.body); res.json({ ok: true }); }));

export default router;
