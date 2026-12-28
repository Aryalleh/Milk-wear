// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Aryalleh (https://github.com/Aryalleh)
// Required Notice: keep this header in all copies. Noncommercial use only; see LICENSE and NOTICE. [id: 8b463744-6dd1-4479-9e2a-35f8cab84656]
// وب‌هوکِ سامانهٔ فاکتور (بدون لاگین، با امضا). هیچ داده‌ای از درخواست استفاده نمی‌شود؛ فقط باعثِ دریافتِ تازهٔ تیکت‌ها می‌شود.
import { Router } from 'express';
import { syncFromHook, verifyHook } from '../support.js';

const router = Router();
router.post('/', async (req, res) => {
  const valid = await verifyHook(req.get('X-Support-Timestamp'), req.get('X-Support-Signature')).catch(() => false);
  if (!valid) return res.status(401).json({ error: 'امضای نامعتبر' });
  res.status(204).end();
  void syncFromHook();
});

export default router;
