package dev.carbon.presence;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

public class MainActivity extends Activity {
    private static final String VERSION_JSON_URL = "https://carbon.is-a.dev/downloads/version.json";

    private final ExecutorService ioExec = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService pollExec = Executors.newSingleThreadScheduledExecutor();
    private ScheduledFuture<?> tvPollTask = null;

    private TextView statusView;
    private TextView tvCodeView;
    private Button tvInitBtn;
    private Button notifBtn;
    private Button usageBtn;
    private Button battBtn;
    private Button appsBtn;
    private Button a11yBtn;
    private Button snoozeBtn;
    private Button pairBtn;
    private Button updateBtn;
    private EditText pairCodeInput;
    private EditText urlInput;
    private EditText tokenInput;

    private String pendingApkUrl = null;
    private String pendingVersionLabel = null;

    private String hubApiBase() {
        String raw = PresenceStore.getHubUrl(this).trim();
        if (raw.isEmpty()) raw = BuildConfig.DEFAULT_HUB_URL;
        return raw.replaceAll("/v1/ingest/?$", "").replaceAll("/+$", "");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        applySetupIntent(intent);
    }

    private void applySetupIntent(Intent intent) {
        if (intent == null || intent.getData() == null) return;
        Uri data = intent.getData();
        if (!"carbonpresence".equals(data.getScheme())) return;
        String host = data.getHost() != null ? data.getHost().toLowerCase() : "";
        if ("pair".equals(host)) {
            String hub = data.getQueryParameter("hub");
            String code = data.getQueryParameter("code");
            if (hub != null && !hub.trim().isEmpty()) {
                String cleanIngest = hub.trim().replaceAll("/+$", "") + "/v1/ingest";
                PresenceStore.setHubUrl(this, cleanIngest);
                if (urlInput != null) urlInput.setText(cleanIngest);
            }
            if (code != null && code.trim().length() == 6) {
                if (pairCodeInput != null) pairCodeInput.setText(code.trim());
                claimPairCode(code.trim());
            }
            return;
        }
        String u = data.getQueryParameter("url");
        String t = data.getQueryParameter("token");
        if (u != null && !u.trim().isEmpty()) {
            PresenceStore.setHubUrl(this, u);
            if (urlInput != null) urlInput.setText(u.trim());
        }
        if (t != null && !t.trim().isEmpty()) {
            PresenceStore.setToken(this, t);
            if (tokenInput != null) tokenInput.setText(t.trim());
        }
        PresenceStore.setSyncEnabled(this, true);
        PresenceService.start(this);
        PresenceService.triggerPoll(this);
        if (statusView != null) refreshUi();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1001);
        }

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#050505"));
        boolean isTv = "tv".equals(BuildConfig.DEVICE_TYPE);
        root.setPadding(isTv ? 72 : 44, isTv ? 48 : 52, isTv ? 72 : 44, 52);

        String profileTag = PresenceStore.isPrivateProfile() ? " · Private Space" : "";
        TextView title = new TextView(this);
        title.setText(getString(R.string.app_name) + " · " + BuildConfig.DEVICE_TYPE + profileTag);
        title.setTextColor(Color.parseColor("#FAFAFA"));
        title.setTextSize(isTv ? 22f : 19f);

        statusView = new TextView(this);
        statusView.setTextColor(Color.parseColor("#A1A1AA"));
        statusView.setTextSize(13f);
        statusView.setPadding(0, 10, 0, 20);

        updateBtn = styledButton("Check for Updates (v" + BuildConfig.VERSION_NAME + ")", v -> {
            if (pendingApkUrl != null) downloadAndInstallApk(pendingApkUrl);
            else checkForUpdates(true);
        });

        snoozeBtn = styledButton("Pause This Device (30m)", v -> {
            if (PresenceStore.isSnoozed(this)) {
                PresenceStore.setSnoozeUntil(this, 0L);
            } else {
                PresenceStore.setSnoozeUntil(this, System.currentTimeMillis() + 30 * 60 * 1000L);
            }
            PresenceService.triggerPoll(this);
            refreshUi();
        });

        Switch syncSwitch = makeSwitch("Background Presence Sync", PresenceStore.isSyncEnabled(this), checked -> {
            PresenceStore.setSyncEnabled(this, checked);
            if (checked) PresenceService.start(this);
            else stopService(new Intent(this, PresenceService.class));
            refreshUi();
        });
        Switch musicSwitch = makeSwitch("Share Music (Now Playing)", PresenceStore.isShareMusic(this), checked -> {
            PresenceStore.setShareMusic(this, checked);
            PresenceService.triggerPoll(this);
        });
        Switch videoSwitch = makeSwitch("Share Watching (YouTube / OTT)", PresenceStore.isShareVideo(this), checked -> {
            PresenceStore.setShareVideo(this, checked);
            PresenceService.triggerPoll(this);
        });
        Switch shortsSwitch = makeSwitch("Ignore YouTube Shorts (<45s)", PresenceStore.isSkipShorts(this), checked -> {
            PresenceStore.setSkipShorts(this, checked);
            PresenceService.triggerPoll(this);
        });
        Switch rebindSwitch = makeSwitch("Auto-Rebind Media Listener", PresenceStore.isAutoRebind(this), checked -> {
            PresenceStore.setAutoRebind(this, checked);
        });

        notifBtn = styledButton("1. Grant Notification / Media Access", v ->
                startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)));
        usageBtn = styledButton("2. Grant App Usage Access", v ->
                startActivity(new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)));
        battBtn = styledButton("3. Disable Battery Restriction", v -> {
            try {
                Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                i.setData(Uri.parse("package:" + getPackageName()));
                startActivity(i);
            } catch (Exception ignored) {
                try {
                    startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                } catch (Exception ignored2) {}
            }
        });
        appsBtn = styledButton("4. Allowed Apps & Types (Music / Watching)", v ->
                startActivity(new Intent(this, AppPickerActivity.class)));
        a11yBtn = styledButton("5. Screen Title Reader (NetMirror / Pikashow)", v -> {
            Intent a11yIntent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
            if (a11yIntent.resolveActivity(getPackageManager()) != null) {
                try {
                    startActivity(a11yIntent);
                    return;
                } catch (Exception ignored) {}
            }
            try {
                startActivity(new Intent(Settings.ACTION_SETTINGS));
                Toast.makeText(this, "Go to Device Preferences -> Accessibility -> Carbon Screen Title Reader", Toast.LENGTH_LONG).show();
            } catch (Exception ignored) {
                Toast.makeText(this, "Accessibility settings hidden on this TV; enable via ADB or TV Settings", Toast.LENGTH_LONG).show();
            }
        });

        pairCodeInput = styledInput("6-digit Pair Code (from /presence)", "", true);

        pairBtn = styledButton("Pair Device With 6-Digit Code", v -> claimPairCode());

        urlInput = styledInput("Hub URL", PresenceStore.getHubUrl(this), false);

        tokenInput = styledInput("Device Token", PresenceStore.getToken(this), false);

        Button saveBtn = styledButton("Save & Sync Now", v -> {
            PresenceStore.setHubUrl(this, urlInput.getText().toString());
            PresenceStore.setToken(this, tokenInput.getText().toString());
            PresenceStore.setSyncEnabled(this, true);
            PresenceService.start(this);
            PresenceService.triggerPoll(this);
            refreshUi();
        });

        applySetupIntent(getIntent());

        root.addView(title);
        root.addView(statusView);
        root.addView(updateBtn);
        root.addView(snoozeBtn);
        root.addView(syncSwitch);
        root.addView(musicSwitch);
        root.addView(videoSwitch);
        root.addView(shortsSwitch);
        root.addView(rebindSwitch);
        if (isTv) {
            Switch tvSleepSwitch = makeSwitch("Clear Stream When TV Sleeps", PresenceStore.isTvSleepClear(this), checked -> {
                PresenceStore.setTvSleepClear(this, checked);
                PresenceService.triggerPoll(this);
            });
            root.addView(tvSleepSwitch);
            tvCodeView = new TextView(this);
            tvCodeView.setTextColor(Color.parseColor("#FAFAFA"));
            tvCodeView.setTextSize(26f);
            tvCodeView.setPadding(0, 8, 0, 8);
            tvCodeView.setVisibility(View.GONE);
            tvInitBtn = styledButton("Get TV Approve Code (no typing)", v -> startTvReversePair());
            root.addView(tvInitBtn);
            root.addView(tvCodeView);
        } else {
            Switch battSwitch = makeSwitch("Share Battery, Temp & Wattage", PresenceStore.isShareBattery(this), checked -> {
                PresenceStore.setShareBattery(this, checked);
                PresenceService.triggerPoll(this);
            });
            root.addView(battSwitch);
            Switch dcSwitch = makeSwitch("Share Discord (app & voice call)", PresenceStore.isShareDiscord(this), checked -> {
                PresenceStore.setShareDiscord(this, checked);
                PresenceService.triggerPoll(this);
            });
            root.addView(dcSwitch);
        }

        root.addView(notifBtn);
        if (!isTv) {
            root.addView(usageBtn);
        }
        root.addView(battBtn);
        root.addView(a11yBtn);

        LinearLayout presetRow = new LinearLayout(this);
        presetRow.setOrientation(LinearLayout.HORIZONTAL);
        String[][] presets = new String[][]{
                {"locked in", "locked in"},
                {"anime", "watching anime"},
                {"afk", "afk"},
                {"clear", ""}
        };
        for (int i = 0; i < presets.length; i++) {
            final String pVal = presets[i][1];
            Button pb = styledButton(presets[i][0], v -> {
                PresenceStore.setGlobalCustomText(this, pVal);
                PresenceService.triggerPoll(this);
                statusView.setText(pVal.isEmpty() ? "cleared custom status" : "preset: " + pVal);
            });
            pb.setGravity(Gravity.CENTER);
            pb.setTextSize(11f);
            pb.setPadding(12, 12, 12, 12);
            LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
            if (i < presets.length - 1) plp.setMarginEnd(8);
            plp.bottomMargin = 10;
            pb.setLayoutParams(plp);
            presetRow.addView(pb);
        }
        root.addView(presetRow);

        root.addView(appsBtn);
        root.addView(pairCodeInput);
        root.addView(pairBtn);
        root.addView(urlInput);
        root.addView(tokenInput);
        root.addView(saveBtn);

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.parseColor("#050505"));
        scroll.addView(root);
        setContentView(scroll);

        if (PresenceStore.isSyncEnabled(this)) {
            PresenceService.start(this);
        }
        checkForUpdates(false);
    }

    @Override
    protected void onResume() {
        super.onResume();
        refreshUi();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (tvPollTask != null) tvPollTask.cancel(true);
        ioExec.shutdownNow();
        pollExec.shutdownNow();
    }

    private void claimPairCode() {
        claimPairCode(pairCodeInput.getText().toString().trim());
    }

    private void claimPairCode(String codeRaw) {
        String code = codeRaw == null ? "" : codeRaw.trim();
        if (code.length() != 6) {
            pairBtn.setText("Enter all 6 digits first");
            return;
        }
        final String claimUrl = hubApiBase() + "/v1/pair/claim";
        pairBtn.setText("Pairing device...");
        ioExec.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(claimUrl).openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(5000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json");
                JSONObject reqBody = new JSONObject();
                reqBody.put("code", code);
                reqBody.put("device", BuildConfig.DEVICE_TYPE);
                try (OutputStreamWriter w = new OutputStreamWriter(conn.getOutputStream(), StandardCharsets.UTF_8)) {
                    w.write(reqBody.toString());
                }
                int status = conn.getResponseCode();
                InputStream stream = status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream();
                StringBuilder sb = new StringBuilder();
                if (stream != null) {
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) sb.append(line);
                    }
                }
                JSONObject json = new JSONObject(sb.toString());
                if (status >= 200 && status < 300 && json.optBoolean("ok", false)) {
                    String newUrl = json.optString("hubUrl", BuildConfig.DEFAULT_HUB_URL);
                    String newToken = json.optString("token", "");
                    runOnUiThread(() -> {
                        PresenceStore.setHubUrl(this, newUrl);
                        PresenceStore.setToken(this, newToken);
                        PresenceStore.setSyncEnabled(this, true);
                        urlInput.setText(newUrl);
                        tokenInput.setText(newToken);
                        pairCodeInput.setText("");
                        pairBtn.setText("Paired & Syncing");
                        PresenceService.start(this);
                        PresenceService.triggerPoll(this);
                        refreshUi();
                    });
                } else {
                    String err = json.optString("error", "Invalid or expired code");
                    runOnUiThread(() -> pairBtn.setText("Pair failed: " + err));
                }
            } catch (Exception e) {
                runOnUiThread(() -> pairBtn.setText("Pair network error · Retry"));
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private void startTvReversePair() {
        if (tvPollTask != null) tvPollTask.cancel(true);
        if (tvInitBtn != null) tvInitBtn.setText("Requesting code...");
        final String base = hubApiBase();
        ioExec.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(base + "/v1/pair/tv-init").openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(5000);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) throw new RuntimeException("HTTP " + status);
                StringBuilder sb = new StringBuilder();
                try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) sb.append(line);
                }
                JSONObject json = new JSONObject(sb.toString());
                String code = json.optString("code", "");
                String secret = json.optString("pollSecret", "");
                if (code.isEmpty() || secret.isEmpty()) throw new RuntimeException("bad response");
                runOnUiThread(() -> {
                    if (tvCodeView != null) {
                        tvCodeView.setVisibility(View.VISIBLE);
                        tvCodeView.setText("CODE: " + code + "  (approve at /presence/pair)");
                    }
                    if (tvInitBtn != null) tvInitBtn.setText("Waiting for approval...");
                });
                tvPollTask = pollExec.scheduleAtFixedRate(() -> pollTvApproval(base, code, secret), 2500L, 2500L, TimeUnit.MILLISECONDS);
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (tvInitBtn != null) tvInitBtn.setText("TV code failed · Tap to retry");
                });
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private void pollTvApproval(String base, String code, String secret) {
        HttpURLConnection conn = null;
        try {
            String pollUrl = base + "/v1/pair/tv-poll?code=" + Uri.encode(code) + "&secret=" + Uri.encode(secret);
            conn = (HttpURLConnection) new URL(pollUrl).openConnection();
            conn.setConnectTimeout(4000);
            conn.setReadTimeout(4000);
            int status = conn.getResponseCode();
            if (status == 404) {
                if (tvPollTask != null) tvPollTask.cancel(true);
                runOnUiThread(() -> {
                    if (tvInitBtn != null) tvInitBtn.setText("Code expired · Tap for new code");
                });
                return;
            }
            if (status != 200) return;
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
            JSONObject json = new JSONObject(sb.toString());
            if ("approved".equals(json.optString("status"))) {
                if (tvPollTask != null) tvPollTask.cancel(true);
                String newUrl = json.optString("hubUrl", BuildConfig.DEFAULT_HUB_URL);
                String newToken = json.optString("token", "");
                runOnUiThread(() -> {
                    PresenceStore.setHubUrl(this, newUrl);
                    PresenceStore.setToken(this, newToken);
                    PresenceStore.setSyncEnabled(this, true);
                    urlInput.setText(newUrl);
                    tokenInput.setText(newToken);
                    if (tvCodeView != null) tvCodeView.setVisibility(View.GONE);
                    if (tvInitBtn != null) tvInitBtn.setText("TV Paired & Syncing");
                    PresenceService.start(this);
                    PresenceService.triggerPoll(this);
                    refreshUi();
                });
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void checkForUpdates(boolean manual) {
        if (manual) updateBtn.setText("Checking version...");
        ioExec.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(VERSION_JSON_URL).openConnection();
                conn.setConnectTimeout(4000);
                conn.setReadTimeout(4000);
                if (conn.getResponseCode() == 200) {
                    StringBuilder sb = new StringBuilder();
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) sb.append(line);
                    }
                    JSONObject json = new JSONObject(sb.toString());
                    int remoteCode = json.optInt("versionCode", BuildConfig.VERSION_CODE);
                    String remoteName = json.optString("versionName", BuildConfig.VERSION_NAME);
                    String apkUrl = "tv".equals(BuildConfig.DEVICE_TYPE)
                            ? json.optString("tvApkUrl", "")
                            : json.optString("phoneApkUrl", "");
                    runOnUiThread(() -> {
                        if (remoteCode > BuildConfig.VERSION_CODE && !apkUrl.isEmpty()) {
                            pendingApkUrl = apkUrl;
                            pendingVersionLabel = remoteName;
                            updateBtn.setText("Install Update v" + remoteName + " ↓");
                        } else {
                            pendingApkUrl = null;
                            updateBtn.setText(manual
                                    ? "Up to date (v" + BuildConfig.VERSION_NAME + ")"
                                    : "Check for Updates (v" + BuildConfig.VERSION_NAME + ")");
                        }
                    });
                    return;
                }
            } catch (Exception ignored) {
            } finally {
                if (conn != null) conn.disconnect();
            }
            if (manual) {
                runOnUiThread(() -> updateBtn.setText("Update check failed · Tap to retry"));
            }
        });
    }

    private void downloadAndInstallApk(String apkUrl) {
        updateBtn.setText("Downloading v" + (pendingVersionLabel != null ? pendingVersionLabel : "latest") + "...");
        ioExec.execute(() -> {
            HttpURLConnection conn = null;
            try {
                File out = new File(getCacheDir(), "update.apk");
                conn = (HttpURLConnection) new URL(apkUrl).openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(15000);
                if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) {
                    throw new RuntimeException("HTTP " + conn.getResponseCode());
                }
                try (InputStream is = conn.getInputStream(); FileOutputStream fos = new FileOutputStream(out)) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = is.read(buf)) > 0) fos.write(buf, 0, n);
                }
                Uri apkUri = Uri.parse("content://" + getPackageName() + ".apkprovider/update.apk");
                runOnUiThread(() -> {
                    updateBtn.setText("Opening installer...");
                    if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
                        startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES)
                                .setData(Uri.parse("package:" + getPackageName())));
                    } else {
                        Intent install = new Intent(Intent.ACTION_VIEW)
                                .setDataAndType(apkUri, "application/vnd.android.package-archive")
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(install);
                    }
                });
            } catch (Exception e) {
                runOnUiThread(() -> updateBtn.setText("Download failed · Tap to retry"));
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private void refreshUi() {
        boolean hasNotif = MediaListenerService.isGranted(this);
        boolean hasUsage = PresenceService.hasUsagePermission(this);
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        boolean noOpt = pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());

        notifBtn.setText(hasNotif ? "1. Media Access: GRANTED" : "1. Grant Notification / Media Access");
        usageBtn.setText(hasUsage ? "2. Usage Access: GRANTED" : "2. Grant App Usage Access");
        battBtn.setText(noOpt ? "3. Battery Unrestricted: GRANTED" : "3. Disable Battery Restriction");
        int allowedCount = PresenceStore.getAllowedPackages(this).size();
        appsBtn.setText("4. Allowed Apps (" + allowedCount + " selected)");
        boolean hasA11y = ScreenTitleAccessibilityService.isGranted(this);
        a11yBtn.setText(hasA11y ? "5. Screen Title Reader: GRANTED" : "5. Enable Title Reader (NetMirror / Pikashow)");
        if (PresenceStore.isSnoozed(this)) {
            long minsLeft = Math.max(1L, (PresenceStore.getSnoozeUntil(this) - System.currentTimeMillis()) / 60000L);
            snoozeBtn.setText("Snoozed (" + minsLeft + "m left) · Tap to Resume");
        } else {
            snoozeBtn.setText("Pause This Device (30m)");
        }

        statusView.setText("status: " + PresenceStore.getLastStatus(this) + " · queued: " + PresenceStore.queueSize(this));
    }

    private interface CheckedHandler {
        void onChange(boolean checked);
    }

    private StateListDrawable focusBg() {
        GradientDrawable focused = new GradientDrawable();
        focused.setColor(Color.parseColor("#18181B"));
        focused.setStroke(3, Color.parseColor("#FAFAFA"));
        focused.setCornerRadius(6f);

        GradientDrawable normal = new GradientDrawable();
        normal.setColor(Color.parseColor("#141417"));
        normal.setStroke(1, Color.parseColor("#27272A"));
        normal.setCornerRadius(6f);

        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_focused}, focused);
        states.addState(new int[]{}, normal);
        return states;
    }

    private Switch makeSwitch(String label, boolean initial, CheckedHandler handler) {
        Switch s = new Switch(this);
        s.setText(label);
        s.setFocusable(true);
        s.setTextColor(Color.parseColor("#E4E4E7"));
        s.setChecked(initial);
        s.setPadding(16, 14, 16, 14);
        s.setBackground(focusBg());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = 10;
        s.setLayoutParams(lp);
        s.setOnCheckedChangeListener((btn, checked) -> handler.onChange(checked));
        return s;
    }

    private EditText styledInput(String hint, String initialText, boolean numeric) {
        EditText ed = new EditText(this);
        ed.setHint(hint);
        if (initialText != null && !initialText.isEmpty()) {
            ed.setText(initialText);
        }
        ed.setTextColor(Color.parseColor("#FAFAFA"));
        ed.setHintTextColor(Color.parseColor("#71717A"));
        ed.setTextSize(14f);
        ed.setSingleLine(true);
        ed.setFocusable(true);
        ed.setFocusableInTouchMode(true);
        if (numeric) {
            ed.setInputType(InputType.TYPE_CLASS_NUMBER);
        }
        ed.setBackground(focusBg());
        ed.setPadding(24, 18, 24, 18);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = 10;
        ed.setLayoutParams(lp);
        ed.setOnClickListener(v -> {
            v.requestFocus();
            InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (imm != null) {
                imm.showSoftInput(v, InputMethodManager.SHOW_IMPLICIT);
            }
        });
        return ed;
    }

    private Button styledButton(String label, View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(label);
        b.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        b.setAllCaps(false);
        b.setFocusable(true);
        b.setTextColor(Color.parseColor("#FAFAFA"));
        b.setBackground(focusBg());
        b.setPadding(28, 20, 28, 20);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = 10;
        b.setLayoutParams(lp);
        b.setOnClickListener(onClick);
        return b;
    }
}
