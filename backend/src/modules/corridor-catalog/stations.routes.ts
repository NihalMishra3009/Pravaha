import { Router } from 'express';
import { catalogService } from './catalog.service';

const router = Router();

router.get('/', async (_req, res, next) => {
  try {
    const data = await catalogService.listStations();
    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.get('/corridor/geojson', async (_req, res, next) => {
  try {
    const data = await catalogService.getCorridorGeoJson();
    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.get('/:code', async (req, res, next) => {
  try {
    const station = await catalogService.getStationByCode(String(req.params.code));
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=120');
    res.json({ station });
  } catch (err) {
    next(err);
  }
});

export default router;
