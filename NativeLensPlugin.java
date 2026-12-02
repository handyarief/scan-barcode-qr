package com.handyarief.scanlens;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.media.ExifInterface;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.vision.barcode.BarcodeScanner;
import com.google.mlkit.vision.barcode.BarcodeScannerOptions;
import com.google.mlkit.vision.barcode.BarcodeScanning;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.codescanner.GmsBarcodeScanner;
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions;
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanner;
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "NativeLens")
public class NativeLensPlugin extends Plugin {
    private ActivityResultLauncher<IntentSenderRequest> scannerLauncher;
    private PluginCall pendingScanCall;
    private final ExecutorService executor = Executors.newFixedThreadPool(2);

    @Override
    public void load() {
        super.load();
        scannerLauncher = getActivity().registerForActivityResult(
            new ActivityResultContracts.StartIntentSenderForResult(),
            result -> {
                PluginCall call = pendingScanCall;
                pendingScanCall = null;
                if (call == null) return;

                if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
                    call.reject("CANCELLED");
                    return;
                }

                GmsDocumentScanningResult scanResult =
                    GmsDocumentScanningResult.fromActivityResultIntent(result.getData());
                if (scanResult == null || scanResult.getPages() == null || scanResult.getPages().isEmpty()) {
                    call.reject("NO_PAGES");
                    return;
                }

                final int pageCount = scanResult.getPages().size();
                final Uri firstImageUri = scanResult.getPages().get(0).getImageUri();
                final GmsDocumentScanningResult.Pdf pdfResult = scanResult.getPdf();
                final Uri pdfUri = pdfResult != null ? pdfResult.getUri() : null;

                executor.execute(() -> {
                    try {
                        File cacheDir = getContext().getCacheDir();
                        File cachedJpg = new File(cacheDir, "latest_scan.jpg");
                        File cachedPdf = new File(cacheDir, "latest_scan.pdf");

                        boolean hasPdf = false;
                        if (pdfUri != null) {
                            hasPdf = copyUriToFile(pdfUri, cachedPdf);
                        } else if (cachedPdf.exists()) {
                            cachedPdf.delete();
                        }

                        String dataUrl = processUriToJpegAndCache(firstImageUri, cachedJpg);
                        if (dataUrl == null || dataUrl.isEmpty()) {
                            call.reject("EMPTY_IMAGE");
                            return;
                        }

                        JSObject ret = new JSObject();
                        ret.put("dataUrl", dataUrl);
                        ret.put("pageCount", pageCount);
                        ret.put("hasPdf", hasPdf);
                        call.resolve(ret);
                    } catch (Exception e) {
                        call.reject("IMAGE_READ_ERROR: " + e.getMessage());
                    }
                });
            }
        );
    }

    private boolean copyUriToFile(Uri sourceUri, File destFile) {
        try (InputStream in = getContext().getContentResolver().openInputStream(sourceUri);
             OutputStream out = new FileOutputStream(destFile)) {
            if (in == null) return false;
            byte[] buf = new byte[16384];
            int len;
            while ((len = in.read(buf)) > 0) {
                out.write(buf, 0, len);
            }
            out.flush();
            return destFile.exists() && destFile.length() > 0;
        } catch (Exception e) {
            return false;
        }
    }

    private int readExifRotation(Uri uri) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return 0;
        try (InputStream is = getContext().getContentResolver().openInputStream(uri)) {
            if (is == null) return 0;
            ExifInterface exif = new ExifInterface(is);
            int orientation = exif.getAttributeInt(
                ExifInterface.TAG_ORIENTATION,
                ExifInterface.ORIENTATION_NORMAL
            );
            if (orientation == ExifInterface.ORIENTATION_ROTATE_90) return 90;
            if (orientation == ExifInterface.ORIENTATION_ROTATE_180) return 180;
            if (orientation == ExifInterface.ORIENTATION_ROTATE_270) return 270;
        } catch (Exception ignored) {}
        return 0;
    }

    private String processUriToJpegAndCache(Uri uri, File cacheFile) throws Exception {
        int rotation = readExifRotation(uri);
        Bitmap orig;
        try (InputStream is = getContext().getContentResolver().openInputStream(uri)) {
            if (is == null) return "";
            orig = BitmapFactory.decodeStream(is);
        }
        if (orig == null) return "";

        Bitmap oriented = orig;
        if (rotation != 0) {
            Matrix matrix = new Matrix();
            matrix.postRotate(rotation);
            oriented = Bitmap.createBitmap(orig, 0, 0, orig.getWidth(), orig.getHeight(), matrix, true);
            if (oriented != orig) orig.recycle();
        }

        int w = oriented.getWidth();
        int h = oriented.getHeight();
        int maxDim = Math.max(w, h);
        Bitmap target = oriented;
        if (maxDim > 2048) {
            float scale = 2048f / maxDim;
            target = Bitmap.createScaledBitmap(
                oriented,
                Math.max(1, Math.round(w * scale)),
                Math.max(1, Math.round(h * scale)),
                true
            );
            if (target != oriented) oriented.recycle();
        }

        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        target.compress(Bitmap.CompressFormat.JPEG, 92, baos);
        byte[] bytes = baos.toByteArray();
        target.recycle();

        try (FileOutputStream fos = new FileOutputStream(cacheFile)) {
            fos.write(bytes);
            fos.flush();
        } catch (Exception ignored) {}

        String b64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
        return "data:image/jpeg;base64," + b64;
    }

    private Bitmap decodeBase64ToBitmap(String rawBase64) {
        if (rawBase64 == null || rawBase64.isEmpty()) return null;
        String b64 = rawBase64;
        int commaIdx = b64.indexOf(',');
        if (commaIdx >= 0) {
            b64 = b64.substring(commaIdx + 1);
        }
        byte[] decoded = Base64.decode(b64, Base64.DEFAULT);
        return BitmapFactory.decodeByteArray(decoded, 0, decoded.length);
    }

    private String sanitizeFileName(String rawName, String fallbackPrefix, String fallbackExt) {
        String candidate = rawName != null ? rawName.trim() : "";
        candidate = candidate.replaceAll("[^A-Za-z0-9._-]", "_").replaceAll("_+", "_");
        while (candidate.startsWith(".")) {
            candidate = candidate.substring(1);
        }
        if (candidate.isEmpty()) {
            String stamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
            return fallbackPrefix + "_" + stamp + fallbackExt;
        }
        if (candidate.length() > 120) {
            int dotIdx = candidate.lastIndexOf('.');
            if (dotIdx > 0 && dotIdx < candidate.length() - 1) {
                String ext = candidate.substring(dotIdx);
                String base = candidate.substring(0, Math.min(dotIdx, 120 - ext.length()));
                candidate = base + ext;
            } else {
                candidate = candidate.substring(0, 120);
            }
        }
        return candidate;
    }

    private String mapBarcodeFormatName(int format) {
        switch (format) {
            case Barcode.FORMAT_QR_CODE: return "QR_CODE";
            case Barcode.FORMAT_CODE_128: return "CODE_128";
            case Barcode.FORMAT_CODE_39: return "CODE_39";
            case Barcode.FORMAT_CODE_93: return "CODE_93";
            case Barcode.FORMAT_CODABAR: return "CODABAR";
            case Barcode.FORMAT_DATA_MATRIX: return "DATA_MATRIX";
            case Barcode.FORMAT_EAN_13: return "EAN_13";
            case Barcode.FORMAT_EAN_8: return "EAN_8";
            case Barcode.FORMAT_ITF: return "ITF";
            case Barcode.FORMAT_UPC_A: return "UPC_A";
            case Barcode.FORMAT_UPC_E: return "UPC_E";
            case Barcode.FORMAT_PDF417: return "PDF_417";
            case Barcode.FORMAT_AZTEC: return "AZTEC";
            default: return "BARCODE";
        }
    }

    // 1. CamScanner Native (Single / Multi-Page + PDF)
    @PluginMethod
    public void scanDocument(PluginCall call) {
        if (pendingScanCall != null) {
            pendingScanCall.reject("CANCELLED");
            pendingScanCall = null;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("NO_ACTIVITY");
            return;
        }

        int requestedLimit = call.getInt("pageLimit", 1);
        int pageLimit = Math.max(1, Math.min(20, requestedLimit));
        boolean includePdf = Boolean.TRUE.equals(call.getBoolean("includePdf", false));

        GmsDocumentScannerOptions.Builder optionsBuilder = new GmsDocumentScannerOptions.Builder()
            .setGalleryImportAllowed(true)
            .setPageLimit(pageLimit)
            .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL);

        if (includePdf) {
            optionsBuilder.setResultFormats(
                GmsDocumentScannerOptions.RESULT_FORMAT_JPEG,
                GmsDocumentScannerOptions.RESULT_FORMAT_PDF
            );
        } else {
            optionsBuilder.setResultFormats(
                GmsDocumentScannerOptions.RESULT_FORMAT_JPEG
            );
        }

        GmsDocumentScannerOptions options = optionsBuilder.build();

        GmsDocumentScanner scanner = GmsDocumentScanning.getClient(options);
        pendingScanCall = call;

        scanner.getStartScanIntent(activity)
            .addOnSuccessListener(intentSender -> activity.runOnUiThread(() -> {
                try {
                    IntentSenderRequest req = new IntentSenderRequest.Builder(intentSender).build();
                    scannerLauncher.launch(req);
                } catch (Exception e) {
                    PluginCall failedCall = pendingScanCall;
                    pendingScanCall = null;
                    if (failedCall != null) {
                        failedCall.reject("LAUNCH_ERROR: " + e.getMessage());
                    }
                }
            }))
            .addOnFailureListener(e -> {
                PluginCall failedCall = pendingScanCall;
                pendingScanCall = null;
                if (failedCall != null) {
                    failedCall.reject("SCANNER_UNAVAILABLE: " + e.getMessage());
                }
            });
    }

    // 2. Live Barcode & QR Scanner Native (Google Code Scanner + Auto-Zoom)
    @PluginMethod
    public void scanBarcode(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("NO_ACTIVITY");
            return;
        }

        activity.runOnUiThread(() -> {
            try {
                GmsBarcodeScannerOptions options = new GmsBarcodeScannerOptions.Builder()
                    .setBarcodeFormats(Barcode.FORMAT_ALL_FORMATS)
                    .enableAutoZoom()
                    .build();

                GmsBarcodeScanner scanner = GmsBarcodeScanning.getClient(activity, options);
                scanner.startScan()
                    .addOnSuccessListener(barcode -> {
                        String rawValue = barcode.getRawValue();
                        String displayValue = barcode.getDisplayValue();
                        String text = (rawValue != null && !rawValue.trim().isEmpty())
                            ? rawValue.trim()
                            : (displayValue != null ? displayValue.trim() : "");
                        if (text.isEmpty()) {
                            call.reject("EMPTY_BARCODE");
                            return;
                        }
                        JSObject ret = new JSObject();
                        ret.put("rawValue", text);
                        ret.put("displayValue", displayValue != null ? displayValue.trim() : text);
                        ret.put("format", mapBarcodeFormatName(barcode.getFormat()));
                        call.resolve(ret);
                    })
                    .addOnCanceledListener(() -> call.reject("CANCELLED"))
                    .addOnFailureListener(e -> call.reject("BARCODE_SCAN_ERROR: " + e.getMessage()));
            } catch (Exception e) {
                call.reject("BARCODE_INIT_ERROR: " + e.getMessage());
            }
        });
    }

    // 3. Google Lens OCR v2 (Offline per-kata & per-karakter)
    @PluginMethod
    public void recognizeText(PluginCall call) {
        String rawBase64 = call.getString("base64", "");
        if (rawBase64 == null || rawBase64.isEmpty()) {
            call.reject("EMPTY_BASE64");
            return;
        }

        executor.execute(() -> {
            Bitmap bitmap = null;
            try {
                bitmap = decodeBase64ToBitmap(rawBase64);
                if (bitmap == null) {
                    call.reject("DECODE_ERROR");
                    return;
                }

                final Bitmap bitmapRef = bitmap;
                final int imgW = bitmapRef.getWidth();
                final int imgH = bitmapRef.getHeight();
                InputImage inputImage = InputImage.fromBitmap(bitmapRef, 0);
                TextRecognizer recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);

                recognizer.process(inputImage)
                    .addOnSuccessListener(visionText -> {
                        JSArray words = new JSArray();
                        for (Text.TextBlock block : visionText.getTextBlocks()) {
                            for (Text.Line line : block.getLines()) {
                                for (Text.Element element : line.getElements()) {
                                    Rect box = element.getBoundingBox();
                                    String text = element.getText();
                                    if (box == null || text == null || text.trim().isEmpty()) continue;

                                    JSObject wObj = new JSObject();
                                    wObj.put("text", text.trim());
                                    Float conf = element.getConfidence();
                                    wObj.put("confidence", conf != null ? Math.round(conf * 100f) : 95);

                                    JSObject bbox = new JSObject();
                                    bbox.put("x0", box.left);
                                    bbox.put("y0", box.top);
                                    bbox.put("x1", box.right);
                                    bbox.put("y1", box.bottom);
                                    wObj.put("bbox", bbox);

                                    JSArray chars = new JSArray();
                                    for (Text.Symbol sym : element.getSymbols()) {
                                        Rect sBox = sym.getBoundingBox();
                                        String sText = sym.getText();
                                        if (sBox == null || sText == null || sText.isEmpty()) continue;

                                        JSObject cObj = new JSObject();
                                        cObj.put("char", sText);
                                        JSObject cBbox = new JSObject();
                                        cBbox.put("x0", sBox.left);
                                        cBbox.put("y0", sBox.top);
                                        cBbox.put("x1", sBox.right);
                                        cBbox.put("y1", sBox.bottom);
                                        cObj.put("bbox", cBbox);
                                        chars.put(cObj);
                                    }
                                    wObj.put("chars", chars);
                                    words.put(wObj);
                                }
                            }
                        }

                        JSObject ret = new JSObject();
                        ret.put("text", visionText.getText());
                        ret.put("width", imgW);
                        ret.put("height", imgH);
                        ret.put("words", words);
                        recognizer.close();
                        if (!bitmapRef.isRecycled()) {
                            bitmapRef.recycle();
                        }
                        call.resolve(ret);
                    })
                    .addOnFailureListener(e -> {
                        recognizer.close();
                        if (!bitmapRef.isRecycled()) {
                            bitmapRef.recycle();
                        }
                        call.reject("OCR_ERROR: " + e.getMessage());
                    });
            } catch (Exception e) {
                if (bitmap != null && !bitmap.isRecycled()) {
                    bitmap.recycle();
                }
                call.reject("OCR_EXCEPTION: " + e.getMessage());
            }
        });
    }

    // 4. Google Lens Deteksi Barcode/QR di Dalam Foto (Multi-Barcode + Bounding Box)
    @PluginMethod
    public void detectBarcodes(PluginCall call) {
        String rawBase64 = call.getString("base64", "");
        if (rawBase64 == null || rawBase64.isEmpty()) {
            call.reject("EMPTY_BASE64");
            return;
        }

        executor.execute(() -> {
            Bitmap bitmap = null;
            try {
                bitmap = decodeBase64ToBitmap(rawBase64);
                if (bitmap == null) {
                    call.reject("DECODE_ERROR");
                    return;
                }

                final Bitmap bitmapRef = bitmap;
                final int imgW = bitmapRef.getWidth();
                final int imgH = bitmapRef.getHeight();
                InputImage inputImage = InputImage.fromBitmap(bitmapRef, 0);
                BarcodeScannerOptions options = new BarcodeScannerOptions.Builder()
                    .setBarcodeFormats(Barcode.FORMAT_ALL_FORMATS)
                    .build();
                BarcodeScanner scanner = BarcodeScanning.getClient(options);

                scanner.process(inputImage)
                    .addOnSuccessListener(barcodes -> {
                        JSArray items = new JSArray();
                        for (Barcode bc : barcodes) {
                            String val = bc.getRawValue();
                            if (val == null || val.trim().isEmpty()) {
                                val = bc.getDisplayValue();
                            }
                            Rect box = bc.getBoundingBox();
                            if (val == null || val.trim().isEmpty() || box == null) continue;

                            JSObject obj = new JSObject();
                            obj.put("text", val.trim());
                            obj.put("format", mapBarcodeFormatName(bc.getFormat()));
                            JSObject bbox = new JSObject();
                            bbox.put("x0", box.left);
                            bbox.put("y0", box.top);
                            bbox.put("x1", box.right);
                            bbox.put("y1", box.bottom);
                            obj.put("bbox", bbox);
                            items.put(obj);
                        }

                        JSObject ret = new JSObject();
                        ret.put("width", imgW);
                        ret.put("height", imgH);
                        ret.put("barcodes", items);
                        scanner.close();
                        if (!bitmapRef.isRecycled()) {
                            bitmapRef.recycle();
                        }
                        call.resolve(ret);
                    })
                    .addOnFailureListener(e -> {
                        scanner.close();
                        if (!bitmapRef.isRecycled()) {
                            bitmapRef.recycle();
                        }
                        call.reject("BARCODE_PHOTO_ERROR: " + e.getMessage());
                    });
            } catch (Exception e) {
                if (bitmap != null && !bitmap.isRecycled()) {
                    bitmap.recycle();
                }
                call.reject("BARCODE_PHOTO_EXCEPTION: " + e.getMessage());
            }
        });
    }

    // 5. CamScanner Simpan & Bagikan Hasil Scan (PDF / JPG Bersih)
    @PluginMethod
    public void saveOrShareDocument(PluginCall call) {
        final String type = call.getString("type", "image"); // "pdf" atau "image"
        final String action = call.getString("action", "share"); // "save" atau "share"
        final String rawBase64 = call.getString("base64", "");

        executor.execute(() -> {
            try {
                boolean isPdf = "pdf".equalsIgnoreCase(type);
                String stamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
                String fileName = isPdf ? ("ScanLens_" + stamp + ".pdf") : ("ScanLens_" + stamp + ".jpg");
                String mimeType = isPdf ? "application/pdf" : "image/jpeg";

                byte[] payload = null;
                File cacheDir = getContext().getCacheDir();
                if (isPdf) {
                    File cachedPdf = new File(cacheDir, "latest_scan.pdf");
                    if (cachedPdf.exists() && cachedPdf.length() > 0) {
                        payload = readFileBytes(cachedPdf);
                    }
                } else {
                    if (rawBase64 != null && !rawBase64.isEmpty()) {
                        String b64 = rawBase64;
                        int commaIdx = b64.indexOf(',');
                        if (commaIdx >= 0) b64 = b64.substring(commaIdx + 1);
                        payload = Base64.decode(b64, Base64.DEFAULT);
                    } else {
                        File cachedJpg = new File(cacheDir, "latest_scan.jpg");
                        if (cachedJpg.exists() && cachedJpg.length() > 0) {
                            payload = readFileBytes(cachedJpg);
                        }
                    }
                }

                if (payload == null || payload.length == 0) {
                    call.reject(isPdf ? "NO_PDF_AVAILABLE" : "NO_IMAGE_AVAILABLE");
                    return;
                }

                Uri contentUri = null;
                String savedLocation = fileName;

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = getContext().getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
                    if (isPdf) {
                        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/ScanLens");
                        contentUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        savedLocation = "Downloads/ScanLens/" + fileName;
                    } else {
                        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/ScanLens");
                        contentUri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                        savedLocation = "Pictures/ScanLens/" + fileName;
                    }

                    if (contentUri != null) {
                        try (OutputStream os = resolver.openOutputStream(contentUri)) {
                            if (os != null) {
                                os.write(payload);
                                os.flush();
                            }
                        }
                    }
                } else {
                    File outDir = getContext().getExternalFilesDir(
                        isPdf ? Environment.DIRECTORY_DOCUMENTS : Environment.DIRECTORY_PICTURES
                    );
                    if (outDir != null && !outDir.exists()) outDir.mkdirs();
                    File outFile = new File(outDir != null ? outDir : cacheDir, fileName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(payload);
                        fos.flush();
                    }
                    savedLocation = outFile.getAbsolutePath();
                    try {
                        contentUri = FileProvider.getUriForFile(
                            getContext(),
                            getContext().getPackageName() + ".fileprovider",
                            outFile
                        );
                    } catch (Exception ignored) {}
                }

                if ("share".equalsIgnoreCase(action) && contentUri != null) {
                    final Uri shareUri = contentUri;
                    Activity activity = getActivity();
                    if (activity != null) {
                        activity.runOnUiThread(() -> {
                            try {
                                Intent shareIntent = new Intent(Intent.ACTION_SEND);
                                shareIntent.setType(mimeType);
                                shareIntent.putExtra(Intent.EXTRA_STREAM, shareUri);
                                shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                                activity.startActivity(
                                    Intent.createChooser(shareIntent, isPdf ? "Bagikan Dokumen PDF" : "Bagikan Hasil Scan")
                                );
                            } catch (Exception ignored) {}
                        });
                    }
                }

                JSObject ret = new JSObject();
                ret.put("saved", true);
                ret.put("fileName", fileName);
                ret.put("location", savedLocation);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("EXPORT_ERROR: " + e.getMessage());
            }
        });
    }

    // 6. Simpan File Umum Native (.xlsx ke Downloads/ScanLens, .png/.jpg ke Pictures/ScanLens)
    @PluginMethod
    public void saveFile(PluginCall call) {
        final String rawBase64 = call.getString("base64", "");
        final String rawFileName = call.getString("fileName", "");
        final String requestedMime = call.getString("mimeType", "application/octet-stream");
        final String requestedCategory = call.getString("category", "downloads");

        if (rawBase64 == null || rawBase64.trim().isEmpty()) {
            call.reject("EMPTY_BASE64");
            return;
        }

        executor.execute(() -> {
            try {
                String b64 = rawBase64.trim();
                int commaIdx = b64.indexOf(',');
                if (commaIdx >= 0) {
                    b64 = b64.substring(commaIdx + 1);
                }

                byte[] payload = Base64.decode(b64, Base64.DEFAULT);
                if (payload == null || payload.length == 0) {
                    call.reject("EMPTY_PAYLOAD");
                    return;
                }

                String resolvedMime = (requestedMime != null && !requestedMime.trim().isEmpty())
                    ? requestedMime.trim()
                    : "application/octet-stream";
                String catLower = requestedCategory != null ? requestedCategory.trim().toLowerCase(Locale.US) : "downloads";
                boolean isImage = "pictures".equals(catLower)
                    || "images".equals(catLower)
                    || resolvedMime.toLowerCase(Locale.US).startsWith("image/");

                String fallbackExt = isImage ? ".png" : ".xlsx";
                String safeFileName = sanitizeFileName(rawFileName, isImage ? "QR_Code" : "Hasil_Scan", fallbackExt);
                String savedLocation;

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = getContext().getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeFileName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, resolvedMime);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                    Uri targetCollection;
                    if (isImage) {
                        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/ScanLens");
                        targetCollection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
                        savedLocation = "Pictures/ScanLens/" + safeFileName;
                    } else {
                        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/ScanLens");
                        targetCollection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
                        savedLocation = "Downloads/ScanLens/" + safeFileName;
                    }

                    Uri contentUri = resolver.insert(targetCollection, values);
                    if (contentUri == null) {
                        call.reject("MEDIASTORE_INSERT_FAILED");
                        return;
                    }

                    try (OutputStream os = resolver.openOutputStream(contentUri)) {
                        if (os == null) {
                            resolver.delete(contentUri, null, null);
                            call.reject("OPEN_OUTPUT_STREAM_FAILED");
                            return;
                        }
                        os.write(payload);
                        os.flush();
                    } catch (Exception writeErr) {
                        try {
                            resolver.delete(contentUri, null, null);
                        } catch (Exception ignored) {}
                        throw writeErr;
                    }

                    ContentValues publishValues = new ContentValues();
                    publishValues.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    resolver.update(contentUri, publishValues, null, null);
                } else {
                    File baseDir = getContext().getExternalFilesDir(
                        isImage ? Environment.DIRECTORY_PICTURES : Environment.DIRECTORY_DOWNLOADS
                    );
                    if (baseDir == null) {
                        baseDir = getContext().getFilesDir();
                    }
                    File targetDir = new File(baseDir, "ScanLens");
                    if (!targetDir.exists()) {
                        targetDir.mkdirs();
                    }
                    File outFile = new File(targetDir, safeFileName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(payload);
                        fos.flush();
                    }
                    if (!outFile.exists() || outFile.length() == 0) {
                        call.reject("FILE_WRITE_FAILED");
                        return;
                    }
                    savedLocation = outFile.getAbsolutePath();
                    if (isImage) {
                        try {
                            MediaScannerConnection.scanFile(
                                getContext(),
                                new String[] { outFile.getAbsolutePath() },
                                new String[] { resolvedMime },
                                null
                            );
                        } catch (Exception ignored) {}
                    }
                }

                JSObject ret = new JSObject();
                ret.put("saved", true);
                ret.put("fileName", safeFileName);
                ret.put("location", savedLocation);
                ret.put("bytes", payload.length);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("SAVE_FILE_ERROR: " + e.getMessage());
            }
        });
    }

    private byte[] readFileBytes(File file) throws Exception {
        try (FileInputStream fis = new FileInputStream(file);
             ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int len;
            while ((len = fis.read(buf)) > 0) {
                baos.write(buf, 0, len);
            }
            return baos.toByteArray();
        }
    }
}
