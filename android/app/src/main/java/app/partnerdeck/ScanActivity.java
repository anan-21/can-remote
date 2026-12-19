package app.partnerdeck;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.SurfaceTexture;
import android.hardware.Camera;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.TextureView;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

import java.io.IOException;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/** A local, one-purpose QR scanner. Never writes a frame or the decoded string to disk. */
@SuppressWarnings("deprecation")
public final class ScanActivity extends Activity implements TextureView.SurfaceTextureListener {
    private static final int CAMERA_PERMISSION = 171;
    private final ExecutorService reader = Executors.newSingleThreadExecutor();
    private final AtomicBoolean decoding = new AtomicBoolean();
    private TextureView preview;
    private Camera camera;
    private TextView hint;
    private long lastSample;
    private boolean resumed;

    private int dp(int size) {
        return Math.round(size * getResources().getDisplayMetrics().density);
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_SECURE);
        FrameLayout page = new FrameLayout(this);
        preview = new TextureView(this);
        page.addView(preview, new FrameLayout.LayoutParams(-1, -1));
        preview.setSurfaceTextureListener(this);
        page.addView(new Finder(), new FrameLayout.LayoutParams(-1, -1));

        TextView title = new TextView(this);
        title.setText("扫描配对码");
        title.setTextSize(22);
        title.setTextColor(Color.WHITE);
        title.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams top = new FrameLayout.LayoutParams(-1, dp(50), Gravity.TOP);
        top.topMargin = dp(55);
        page.addView(title, top);

        hint = new TextView(this);
        hint.setText("将电脑上的伙伴台二维码放入框内\n识别后会自动连接");
        hint.setTextSize(15);
        hint.setTextColor(Color.WHITE);
        hint.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams note = new FrameLayout.LayoutParams(-1, dp(64), Gravity.BOTTOM);
        note.bottomMargin = dp(116);
        page.addView(hint, note);

        Button cancel = new Button(this);
        cancel.setText("返回手动配对");
        cancel.setOnClickListener(v -> finish());
        FrameLayout.LayoutParams bottom = new FrameLayout.LayoutParams(dp(190), dp(56),
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        bottom.bottomMargin = dp(50);
        page.addView(cancel, bottom);
        setContentView(page);

        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_PERMISSION);
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(code, permissions, grants);
        if (code != CAMERA_PERMISSION) return;
        if (grants.length == 0 || grants[0] != PackageManager.PERMISSION_GRANTED)
            fail("未允许相机权限，请粘贴配对串或手动输入");
        else openCamera();
    }

    private void fail(String message) {
        setResult(RESULT_CANCELED, new Intent().putExtra("error", message));
        finish();
    }

    private void openCamera() {
        if (camera != null || !resumed || !preview.isAvailable()
                || checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return;
        try {
            int id = 0;
            Camera.CameraInfo info = new Camera.CameraInfo();
            for (int i = 0; i < Camera.getNumberOfCameras(); i++) {
                Camera.getCameraInfo(i, info);
                if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) { id = i; break; }
            }
            Camera.getCameraInfo(id, info);
            camera = Camera.open(id);
            int rotation = getWindowManager().getDefaultDisplay().getRotation() * 90;
            int degrees = info.facing == Camera.CameraInfo.CAMERA_FACING_BACK
                    ? (info.orientation - rotation + 360) % 360
                    : (360 - (info.orientation + rotation) % 360) % 360;
            camera.setDisplayOrientation(degrees);
            Camera.Parameters p = camera.getParameters();
            Camera.Size best = p.getPreviewSize();
            for (Camera.Size size : p.getSupportedPreviewSizes()) {
                if (Math.abs(size.width - 1280) < Math.abs(best.width - 1280)) best = size;
            }
            int width = best.width, height = best.height;
            p.setPreviewSize(width, height);
            p.setPreviewFormat(ImageFormat.NV21);
            if (p.getSupportedFocusModes().contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE))
                p.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            camera.setParameters(p);
            camera.setPreviewTexture(preview.getSurfaceTexture());

            float viewRatio = (float) preview.getWidth() / preview.getHeight();
            float imageRatio = degrees % 180 == 0 ? (float) width / height : (float) height / width;
            Matrix crop = new Matrix();
            crop.setScale(Math.max(1f, imageRatio / viewRatio), Math.max(1f, viewRatio / imageRatio),
                    preview.getWidth() / 2f, preview.getHeight() / 2f);
            preview.setTransform(crop);
            camera.setPreviewCallback((frame, owner) -> {
                long time = SystemClock.elapsedRealtime();
                if (frame == null || time - lastSample < 170 || !decoding.compareAndSet(false, true)) return;
                lastSample = time;
                reader.execute(() -> {
                    try {
                        decode(new PlanarYUVLuminanceSource(frame, width, height, 0, 0, width, height, false), owner);
                    } finally {
                        decoding.set(false);
                    }
                });
            });
            camera.startPreview();
        } catch (IOException | RuntimeException e) {
            closeCamera();
            fail("无法打开相机，请粘贴配对串");
        }
    }

    private void decode(LuminanceSource image, Camera owner) {
        QRCodeReader decoder = new QRCodeReader();
        for (LuminanceSource source : new LuminanceSource[]{image, image.invert()}) {
            try {
                String value = decoder.decode(new BinaryBitmap(new HybridBinarizer(source)),
                        Collections.singletonMap(DecodeHintType.TRY_HARDER, Boolean.TRUE)).getText().trim();
                runOnUiThread(() -> {
                    if (!resumed || isFinishing() || camera != owner) return;
                    if (!value.startsWith("partnerdeck://pair?")) {
                        hint.setText("这不是伙伴台配对码\n请对准电脑终端中的二维码");
                        return;
                    }
                    setResult(RESULT_OK, new Intent().putExtra("uri", value));
                    finish();
                });
                return;
            } catch (ReaderException | RuntimeException ignored) {
                // A frame with no readable code is expected. Try the next one.
            }
        }
    }

    private void closeCamera() {
        if (camera != null) {
            camera.setPreviewCallback(null);
            camera.release();
            camera = null;
        }
    }

    @Override protected void onResume() { super.onResume(); resumed = true; openCamera(); }
    @Override protected void onPause() { resumed = false; closeCamera(); super.onPause(); }
    @Override protected void onDestroy() { reader.shutdownNow(); super.onDestroy(); }
    @Override public void onSurfaceTextureAvailable(SurfaceTexture s, int w, int h) { openCamera(); }
    @Override public void onSurfaceTextureUpdated(SurfaceTexture s) {}
    @Override public void onSurfaceTextureSizeChanged(SurfaceTexture s, int w, int h) {}
    @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture s) { closeCamera(); return true; }

    private final class Finder extends View {
        private final Paint brush = new Paint(Paint.ANTI_ALIAS_FLAG);
        Finder() { super(ScanActivity.this); }
        @Override protected void onDraw(Canvas canvas) {
            int w = getWidth(), h = getHeight();
            float half = Math.min(w * .38f, h * .21f);
            float center = h * .46f;
            RectF box = new RectF(w / 2f - half, center - half, w / 2f + half, center + half);
            canvas.save();
            canvas.clipOutRect(box);
            canvas.drawColor(0xB410223A);
            canvas.restore();
            brush.setStyle(Paint.Style.STROKE);
            brush.setStrokeWidth(dp(3));
            brush.setColor(0xFF77F8D3);
            canvas.drawRoundRect(box, dp(15), dp(15), brush);
        }
    }
}
