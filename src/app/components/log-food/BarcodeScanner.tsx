import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCheck, Loader2, RotateCcw, ScanLine, ShoppingBag, X } from 'lucide-react';
import { motion } from 'motion/react';
import type { FoodItem } from '../../types';
import { getFoodByBarcode } from '../../services/foodService';
import { MacroLine } from '../sazon';

/**
 * Barcode scanning, unchanged camera logic from the old logger (native
 * BarcodeDetector first, zxing fallback) — what changed is where the food
 * goes: into the meal she is building, not straight into the day.
 */
export function BarcodeScanner({ onClose, onFood }: {
  onClose: () => void;
  onFood: (food: FoodItem) => void;
}) {
  const [scanActive, setScanActive] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scannedFood, setScannedFood] = useState<FoodItem | null>(null);
  const [scanLookingUp, setScanLookingUp] = useState(false);
  // When a scan result contradicts itself (calories vs macros), the user
  // corrects the numbers from the package label before anything is
  // logged — the label in her hand wins over any database.
  const [labelEdit, setLabelEdit] = useState<{ calories: string; protein: string; carbs: string; fat: string } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const scanCtrlRef = useRef<{ stop: () => void } | null>(null);

  const stopScanner = useCallback(() => {
    scanCtrlRef.current?.stop();
    scanCtrlRef.current = null;
    setScanActive(false);
  }, []);

  const startScanner = useCallback(async () => {
    if (!videoRef.current) return;
    setScanError(null);
    setScannedFood(null);
    setLabelEdit(null);
    setScanActive(true);

    const videoEl = videoRef.current;

    // Shared handler once a barcode is decoded
    const handleCode = async (code: string) => {
      const normalisedCode = code.replace(/\D/g, '');
      if (!/^\d{6,14}$/.test(normalisedCode)) {
        setScanActive(false);
        setScanError('Could not read barcode clearly. Try scanning again.');
        return;
      }

      setScanActive(false);
      setScanLookingUp(true);
      try {
        const food = await getFoodByBarcode(normalisedCode);
        setScannedFood(food);
        setLabelEdit(food.nutritionWarning ? {
          calories: String(food.calories),
          protein: String(food.protein),
          carbs: String(food.carbs),
          fat: String(food.fat),
        } : null);
      } catch {
        setScanError('Product not found — try searching by name instead.');
      } finally {
        setScanLookingUp(false);
      }
    };

    // Back camera at high resolution — closer pixels = faster barcode lock
    const videoConstraints = {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    };

    try {
      // ── Fast path: native BarcodeDetector API (Chrome / Android) ────────────
      if ('BarcodeDetector' in window) {
        let stopped = false;
        let stream: MediaStream | null = null;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints });
          videoEl.srcObject = stream;
          await videoEl.play();

          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const detector = new (window as any).BarcodeDetector({
            formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39'],
          });

          scanCtrlRef.current = {
            stop: () => {
              stopped = true;
              stream?.getTracks().forEach(t => t.stop());
              videoEl.srcObject = null;
            },
          };

          const scanFrame = async () => {
            if (stopped) return;
            if (videoEl.readyState >= 2) {
              try {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const codes: any[] = await detector.detect(videoEl);
                if (codes.length > 0) {
                  scanCtrlRef.current?.stop();
                  scanCtrlRef.current = null;
                  await handleCode(codes[0].rawValue);
                  return;
                }
              } catch { /* ignore per-frame errors */ }
            }
            requestAnimationFrame(scanFrame);
          };
          requestAnimationFrame(scanFrame);
          return;
        } catch {
          // BarcodeDetector unavailable or camera denied — fall through to zxing
          stopped = true;
          stream?.getTracks().forEach(t => t.stop());
          videoEl.srcObject = null;
        }
      }

      // ── Fallback: zxing restricted to EAN/UPC only (skips QR, Aztec, etc.) ──
      const [{ BrowserMultiFormatReader }, { DecodeHintType, BarcodeFormat }] = await Promise.all([
        import('@zxing/browser'),
        import('@zxing/library'),
      ]);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const hints = new Map<any, any>([
        [DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A,
          BarcodeFormat.UPC_E,
          BarcodeFormat.CODE_128,
        ]],
      ]);

      const reader = new BrowserMultiFormatReader(hints);
      const controls = await reader.decodeFromConstraints(
        { video: videoConstraints },
        videoEl,
        async (result, _err) => {
          if (!result) return;
          controls.stop();
          scanCtrlRef.current = null;
          await handleCode(result.getText());
        }
      );
      scanCtrlRef.current = controls;
    } catch {
      setScanActive(false);
      setScanError('Camera access denied. Please allow camera permissions and try again.');
    }
  }, []);

  useEffect(() => {
    void startScanner();
    return () => stopScanner();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 z-[110] bg-black flex flex-col">
      <video ref={videoRef} className="absolute inset-0 w-full h-full object-cover" autoPlay muted playsInline />
      <div className="absolute inset-0 bg-black/30 pointer-events-none" />
      <button onClick={onClose} aria-label="Close scanner"
        className="absolute top-14 left-4 z-10 w-11 h-11 rounded-full bg-black/50 flex items-center justify-center">
        <X className="w-5 h-5 text-white" />
      </button>
      <div className="absolute top-14 left-0 right-0 flex justify-center z-10 pointer-events-none">
        <span className="text-white font-semibold text-base">Scan barcode</span>
      </div>
      <div className="absolute inset-0 flex items-center justify-center" style={{ marginBottom: '30%' }}>
        <div className="relative w-[78%]" style={{ aspectRatio: '3/2' }}>
          {[
            'top-0 left-0 border-t-[3px] border-l-[3px] rounded-tl-xl',
            'top-0 right-0 border-t-[3px] border-r-[3px] rounded-tr-xl',
            'bottom-0 left-0 border-b-[3px] border-l-[3px] rounded-bl-xl',
            'bottom-0 right-0 border-b-[3px] border-r-[3px] rounded-br-xl',
          ].map((cls) => <div key={cls} className={`absolute w-8 h-8 border-white ${cls}`} />)}
          {scanActive && (
            <motion.div className="absolute left-2 right-2 h-[2px] bg-white"
              animate={{ top: ['0%', '100%', '0%'] }}
              transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut' }} />
          )}
        </div>
      </div>
      {scanLookingUp && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60 gap-3 z-20">
          <Loader2 className="w-10 h-10 text-white animate-spin" />
          <p className="text-white font-semibold">Looking up that product…</p>
        </div>
      )}
      <div className="absolute bottom-0 left-0 right-0 z-10 bg-white rounded-t-[28px] px-5 pt-5"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 34px) + 24px)' }}>
        {scanError && (
          <div className="rounded-[18px] bg-[#F7F0EC] p-4">
            <p className="text-sm font-semibold text-[var(--sazon-espresso)]">{scanError}</p>
            <div className="flex gap-4 mt-3">
              <button onClick={() => { setScanError(null); void startScanner(); }}
                className="inline-flex items-center gap-1.5 text-sm font-extrabold text-[var(--sazon-burgundy)]">
                <RotateCcw className="w-4 h-4" /> Scan again
              </button>
              <button onClick={onClose} className="text-sm font-bold text-[var(--sazon-muted)]">
                Search or describe it instead
              </button>
            </div>
          </div>
        )}
        {scannedFood && !scanLookingUp && (
          <div>
            <div className="flex items-start gap-3">
              <span className="w-10 h-10 rounded-full bg-[#F3E6E9] grid place-items-center flex-shrink-0">
                <ShoppingBag className="w-5 h-5 text-[var(--sazon-burgundy)]" />
              </span>
              <div className="flex-1 min-w-0">
                <p className="font-extrabold text-[var(--sazon-espresso)] leading-tight">{scannedFood.name}</p>
                {scannedFood.brand && <p className="text-xs text-[var(--sazon-muted)] mt-0.5">{scannedFood.brand}</p>}
                <p className="text-xs text-[var(--sazon-muted)] mt-0.5">
                  Per {scannedFood.servingSize} {scannedFood.servingUnit}
                </p>
                <p className="mt-1"><MacroLine macros={scannedFood} /></p>
              </div>
            </div>
            {scannedFood.nutritionWarning && labelEdit && (
              <div className="mt-4 rounded-[18px] bg-[#FFF7E8] border border-[#E8C97A] p-4">
                <p className="flex items-start gap-2 text-sm font-semibold text-[#7A5A12]">
                  <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                  <span>These numbers don&apos;t add up — {scannedFood.nutritionWarning} Fix them from the package label below; what you enter here is what gets logged.</span>
                </p>
                <div className="grid grid-cols-4 gap-2 mt-3">
                  {([
                    ['calories', 'Calories'],
                    ['protein', 'Protein g'],
                    ['carbs', 'Carbs g'],
                    ['fat', 'Fat g'],
                  ] as const).map(([key, label]) => (
                    <label key={key} className="block">
                      <span className="block text-[11px] font-bold text-[#7A5A12] mb-1">{label}</span>
                      <input
                        type="number" inputMode="decimal" min="0"
                        value={labelEdit[key]}
                        onChange={(e) => setLabelEdit({ ...labelEdit, [key]: e.target.value })}
                        className="w-full h-11 rounded-xl border border-[#E8C97A] bg-white px-2 text-center text-sm font-bold text-[var(--sazon-espresso)]"
                      />
                    </label>
                  ))}
                </div>
              </div>
            )}
            <div className="flex gap-3 mt-4">
              <button onClick={() => { setScanError(null); setScannedFood(null); setLabelEdit(null); void startScanner(); }}
                className="inline-flex items-center gap-1.5 px-4 h-12 rounded-full border border-[var(--sazon-border)] text-sm font-bold text-[var(--sazon-muted)]">
                <RotateCcw className="w-4 h-4" /> Scan again
              </button>
              <button onClick={() => {
                if (labelEdit && scannedFood.nutritionWarning) {
                  const num = (v: string, fallback: number) => {
                    const n = Number(v);
                    return Number.isFinite(n) && n >= 0 ? n : fallback;
                  };
                  const { nutritionWarning: _dropped, ...rest } = scannedFood;
                  onFood({
                    ...rest,
                    calories: num(labelEdit.calories, scannedFood.calories),
                    protein: num(labelEdit.protein, scannedFood.protein),
                    carbs: num(labelEdit.carbs, scannedFood.carbs),
                    fat: num(labelEdit.fat, scannedFood.fat),
                  });
                } else {
                  onFood(scannedFood);
                }
              }}
                className="sazon-leopard-cta flex-1 h-12 rounded-full inline-flex items-center justify-center gap-2 text-sm font-extrabold">
                <CheckCheck className="w-4 h-4" /> Add to my meal
              </button>
            </div>
          </div>
        )}
        {!scannedFood && !scanError && (
          <div className="py-1 text-center">
            {!scanActive && !scanLookingUp ? (
              <button onClick={() => void startScanner()}
                className="sazon-leopard-cta w-full h-12 rounded-full inline-flex items-center justify-center gap-2 text-sm font-extrabold">
                <ScanLine className="w-4 h-4" /> Start camera
              </button>
            ) : <p className="text-sm text-[var(--sazon-muted)]">Point the camera at a barcode.</p>}
          </div>
        )}
      </div>
    </motion.div>
  );
}
