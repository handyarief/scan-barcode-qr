package com.handyarief.scanlens;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Rect;
import android.net.Uri;
import android.util.Base64;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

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
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "NativeLens")
public class NativeLensPlugin extends Plugin {
    private ActivityResultLauncher<IntentSenderRequest> scannerLauncher;
    private PluginCall pendingScanCall;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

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

                Uri imageUri = scanResult.getPages().get(0).getImageUri();
                executor.execute(() -> {
                    try {
                        String dataUrl = uriToDataUrl(imageUri);
                        if (dataUrl == null || dataUrl.isEmpty()) {
                            call.reject("EMPTY_IMAGE");
                            return;
                        }
                        JSObject ret = new JSObject();
                        ret.put("dataUrl", dataUrl);
                        call.resolve(ret);
                    } catch (Exception e) {
                        call.reject("IMAGE_READ_ERROR: " + e.getMessage());
                    }
                });
            }
        );
    }

    private String uriToDataUrl(Uri uri) throws Exception {
        InputStream is = getContext().getContentResolver().openInputStream(uri);
        if (is == null) return "";
        Bitmap orig = BitmapFactory.decodeStream(is);
        is.close();
        if (orig == null) return "";

        int w = orig.getWidth();
        int h = orig.getHeight();
        int maxDim = Math.max(w, h);
        Bitmap target = orig;
        if (maxDim > 2048) {
            float scale = 2048f / maxDim;
            target = Bitmap.createScaledBitmap(
                orig,
                Math.max(1, Math.round(w * scale)),
                Math.max(1, Math.round(h * scale)),
                true
            );
        }

        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        target.compress(Bitmap.CompressFormat.JPEG, 92, baos);
        byte[] bytes = baos.toByteArray();
        String b64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
        return "data:image/jpeg;base64," + b64;
    }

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

        GmsDocumentScannerOptions options = new GmsDocumentScannerOptions.Builder()
            .setGalleryImportAllowed(true)
            .setPageLimit(1)
            .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_JPEG)
            .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL)
            .build();

        GmsDocumentScanner scanner = GmsDocumentScanning.getClient(options);
        pendingScanCall = call;

        scanner.getStartScanIntent(activity)
            .addOnSuccessListener(intentSender -> {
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
            })
            .addOnFailureListener(e -> {
                PluginCall failedCall = pendingScanCall;
                pendingScanCall = null;
                if (failedCall != null) {
                    failedCall.reject("SCANNER_UNAVAILABLE: " + e.getMessage());
                }
            });
    }

    @PluginMethod
    public void recognizeText(PluginCall call) {
        String rawBase64 = call.getString("base64", "");
        if (rawBase64 == null || rawBase64.isEmpty()) {
            call.reject("EMPTY_BASE64");
            return;
        }

        executor.execute(() -> {
            try {
                String b64 = rawBase64;
                int commaIdx = b64.indexOf(',');
                if (commaIdx >= 0) {
                    b64 = b64.substring(commaIdx + 1);
                }

                byte[] decoded = Base64.decode(b64, Base64.DEFAULT);
                Bitmap bitmap = BitmapFactory.decodeByteArray(decoded, 0, decoded.length);
                if (bitmap == null) {
                    call.reject("DECODE_ERROR");
                    return;
                }

                final int imgW = bitmap.getWidth();
                final int imgH = bitmap.getHeight();
                InputImage inputImage = InputImage.fromBitmap(bitmap, 0);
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
                        call.resolve(ret);
                    })
                    .addOnFailureListener(e -> {
                        recognizer.close();
                        call.reject("OCR_ERROR: " + e.getMessage());
                    });
            } catch (Exception e) {
                call.reject("OCR_EXCEPTION: " + e.getMessage());
            }
        });
    }
}

