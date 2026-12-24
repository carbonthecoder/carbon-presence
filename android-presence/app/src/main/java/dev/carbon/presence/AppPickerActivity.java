package dev.carbon.presence;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

public class AppPickerActivity extends Activity {
    private static class AppEntry {
        final String label;
        final String pkg;
        final Drawable icon;
        AppEntry(String label, String pkg, Drawable icon) {
            this.label = label;
            this.pkg = pkg;
            this.icon = icon;
        }
    }

    private final List<AppEntry> allApps = new ArrayList<>();
    private Set<String> selected;
    private LinearLayout listLayout;
    private TextView countView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        selected = PresenceStore.getAllowedPackages(this);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#0A0A0A"));
        root.setPadding(40, 48, 40, 48);

        TextView header = new TextView(this);
        String profileLabel = PresenceStore.isPrivateProfile()
                ? "Private Space"
                : ("tv".equals(BuildConfig.DEVICE_TYPE) ? "Android TV" : "Main Profile");
        header.setText("Allowed Apps · " + profileLabel);
        header.setTextColor(Color.parseColor("#FAFAFA"));
        header.setTextSize(18f);

        countView = new TextView(this);
        countView.setTextColor(Color.parseColor("#A1A1AA"));
        countView.setTextSize(12f);
        countView.setPadding(0, 8, 0, 14);

        EditText searchInput = new EditText(this);
        searchInput.setHint("Search apps...");
        searchInput.setTextColor(Color.parseColor("#FAFAFA"));
        searchInput.setHintTextColor(Color.parseColor("#71717A"));
        searchInput.setTextSize(14f);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setPadding(0, 12, 0, 18);

        Button clearBtn = actionBtn("Clear All", v -> {
            selected.clear();
            PresenceStore.setAllowedPackages(this, selected);
            renderList(searchInput.getText().toString());
        });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.setMarginEnd(16);
        clearBtn.setLayoutParams(lp);

        Button doneBtn = actionBtn("Done & Sync", v -> {
            PresenceStore.setAllowedPackages(this, selected);
            PresenceService.triggerPoll(this);
            finish();
        });
        actions.addView(clearBtn);
        actions.addView(doneBtn);

        listLayout = new LinearLayout(this);
        listLayout.setOrientation(LinearLayout.VERTICAL);

        ScrollView scroll = new ScrollView(this);
        scroll.addView(listLayout);

        root.addView(header);
        root.addView(countView);
        root.addView(searchInput);
        root.addView(actions);
        root.addView(scroll);
        setContentView(root);

        loadLaunchableApps();
        renderList("");

        searchInput.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {
                renderList(s == null ? "" : s.toString());
            }
            @Override public void afterTextChanged(Editable s) {}
        });
    }

    private void loadLaunchableApps() {
        PackageManager pm = getPackageManager();
        Map<String, AppEntry> dedup = new HashMap<>();
        String selfPkg = getPackageName();
        String[] cats = new String[]{Intent.CATEGORY_LAUNCHER, Intent.CATEGORY_LEANBACK_LAUNCHER};
        for (String cat : cats) {
            Intent q = new Intent(Intent.ACTION_MAIN, null);
            q.addCategory(cat);
            List<ResolveInfo> resolved = pm.queryIntentActivities(q, 0);
            for (ResolveInfo ri : resolved) {
                if (ri.activityInfo == null) continue;
                String pkg = ri.activityInfo.packageName;
                if (pkg == null || pkg.equals(selfPkg) || dedup.containsKey(pkg)) continue;
                String label = ri.loadLabel(pm).toString();
                Drawable icon = null;
                try { icon = ri.loadIcon(pm); } catch (Exception ignored) {}
                dedup.put(pkg, new AppEntry(label, pkg, icon));
            }
        }
        allApps.clear();
        allApps.addAll(dedup.values());
        Collections.sort(allApps, (a, b) -> {
            boolean sa = selected.contains(a.pkg);
            boolean sb = selected.contains(b.pkg);
            if (sa != sb) return sa ? -1 : 1;
            return a.label.compareToIgnoreCase(b.label);
        });
    }

    private static String nextKindTag(String cur) {
        if ("coding".equals(cur)) return "watching";
        if ("watching".equals(cur)) return "music";
        if ("music".equals(cur)) return "gaming";
        if ("gaming".equals(cur)) return "";
        return "coding";
    }

    private static String formatKindTag(String k) {
        if ("coding".equals(k)) return "CODING";
        if ("watching".equals(k)) return "WATCHING";
        if ("music".equals(k)) return "MUSIC";
        if ("gaming".equals(k)) return "GAMING";
        return "AUTO";
    }

    private void showCustomTextDialog(AppEntry item, TextView subView) {
        EditText input = new EditText(this);
        input.setHint("Custom text below app (optional)");
        input.setText(PresenceStore.getPackageCustomText(this, item.pkg));
        input.setSingleLine(true);
        new AlertDialog.Builder(this)
                .setTitle(item.label)
                .setView(input)
                .setPositiveButton("Save", (d, w) -> {
                    String txt = input.getText().toString().trim();
                    PresenceStore.setPackageCustomText(this, item.pkg, txt);
                    subView.setText(txt.isEmpty() ? "tap to set custom text" : txt);
                    PresenceService.triggerPoll(this);
                })
                .setNegativeButton("Clear", (d, w) -> {
                    PresenceStore.setPackageCustomText(this, item.pkg, "");
                    subView.setText("tap to set custom text");
                    PresenceService.triggerPoll(this);
                })
                .show();
    }

    private void renderList(String query) {
        listLayout.removeAllViews();
        String q = query.trim().toLowerCase(Locale.ROOT);
        countView.setText("Allowlist: " + selected.size() + " enabled (" + allApps.size() + " apps). Tap badge to set AUTO / MUSIC / WATCHING.");

        for (AppEntry item : allApps) {
            if (!q.isEmpty() && !item.label.toLowerCase(Locale.ROOT).contains(q)
                    && !item.pkg.toLowerCase(Locale.ROOT).contains(q)) {
                continue;
            }
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(16, 14, 16, 14);
            row.setBackground(focusCardBg());
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            rlp.bottomMargin = 8;
            row.setLayoutParams(rlp);

            CheckBox cb = new CheckBox(this);
            cb.setChecked(selected.contains(item.pkg));
            cb.setFocusable(true);
            cb.setOnCheckedChangeListener((buttonView, isChecked) -> {
                if (isChecked) selected.add(item.pkg);
                else selected.remove(item.pkg);
                PresenceStore.setAllowedPackages(this, selected);
                countView.setText("Allowlist: " + selected.size() + " enabled (" + allApps.size() + " apps).");
            });
            row.addView(cb);

            if (item.icon != null) {
                ImageView iv = new ImageView(this);
                iv.setImageDrawable(item.icon);
                LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(72, 72);
                ilp.setMarginStart(10);
                ilp.setMarginEnd(18);
                iv.setLayoutParams(ilp);
                row.addView(iv);
            }

            LinearLayout metaCol = new LinearLayout(this);
            metaCol.setOrientation(LinearLayout.VERTICAL);
            metaCol.setLayoutParams(new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            TextView tvName = new TextView(this);
            tvName.setText(item.label);
            tvName.setTextColor(Color.parseColor("#FAFAFA"));
            tvName.setTextSize(14f);
            TextView tvPkg = new TextView(this);
            String curText = PresenceStore.getPackageCustomText(this, item.pkg);
            tvPkg.setText(curText.isEmpty() ? "tap to set custom text" : curText);
            tvPkg.setTextColor(Color.parseColor("#71717A"));
            tvPkg.setTextSize(11f);
            metaCol.addView(tvName);
            metaCol.addView(tvPkg);
            metaCol.setOnClickListener(v -> showCustomTextDialog(item, tvPkg));
            row.addView(metaCol);

            String curKind = PresenceStore.getPackageKindOverride(this, item.pkg);
            Button tagBtn = actionBtn(formatKindTag(curKind), v -> {
                String updated = nextKindTag(PresenceStore.getPackageKindOverride(this, item.pkg));
                PresenceStore.setPackageKindOverride(this, item.pkg, updated);
                ((Button) v).setText(formatKindTag(updated));
                PresenceService.triggerPoll(this);
            });
            tagBtn.setTextSize(11f);
            tagBtn.setPadding(20, 12, 20, 12);
            row.addView(tagBtn);

            listLayout.addView(row);
        }
    }

    private StateListDrawable focusCardBg() {
        GradientDrawable focused = new GradientDrawable();
        focused.setColor(Color.parseColor("#18181B"));
        focused.setStroke(3, Color.parseColor("#FAFAFA"));
        focused.setCornerRadius(6f);

        GradientDrawable normal = new GradientDrawable();
        normal.setColor(Color.parseColor("#121214"));
        normal.setStroke(1, Color.parseColor("#27272A"));
        normal.setCornerRadius(6f);

        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_focused}, focused);
        states.addState(new int[]{}, normal);
        return states;
    }

    private Button actionBtn(String label, View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setFocusable(true);
        b.setTextColor(Color.parseColor("#FAFAFA"));
        b.setBackground(focusCardBg());
        b.setPadding(24, 16, 24, 16);
        b.setOnClickListener(onClick);
        return b;
    }
}
