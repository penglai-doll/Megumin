package dev.megumin.localnotes;

import android.app.Activity;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;

/** An offline single-pointer display. Saves only its own local demo records. */
public final class TouchDemoActivity extends Activity {
    private static final int BG = 0xFF0C1424, PANEL = 0xFF14233A, INK = 0xFFF1F6FF;
    private static final int BLUE = 0xFF7DB9FF, GREEN = 0xFF5AE2BD;
    private static final int AMBER = 0xFFFFCD68, CORAL = 0xFFFF8479;
    private TextView status, counts, position, timing;
    private int taps;

    private int dp(float value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private GradientDrawable rounded(int color) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(12));
        return shape;
    }

    private TextView label(LinearLayout parent, String value, int size, int color) {
        TextView text = new TextView(this);
        text.setText(value);
        text.setTextSize(size);
        text.setTextColor(color);
        text.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        text.setPadding(0, dp(3), 0, dp(3));
        parent.addView(text, MATCH_PARENT, WRAP_CONTENT);
        return text;
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        LocalNotes.seed(this);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        boolean wide = getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(wide ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);
        int edge = dp(wide ? 10 : 16);
        root.setPadding(edge, edge, edge, edge);
        LinearLayout heading = new LinearLayout(this);
        heading.setOrientation(LinearLayout.VERTICAL);
        if (wide) root.addView(heading, new LinearLayout.LayoutParams(0, MATCH_PARENT, 0.95f));
        else root.addView(heading, MATCH_PARENT, WRAP_CONTENT);
        label(heading, "TOUCH LAB    /    触摸测试", 14, 0xFF9EAFCA);
        status = label(heading, "READY   等待触摸", wide ? 20 : 25, INK);
        status.setTypeface(Typeface.DEFAULT_BOLD);
        counts = label(heading, "触摸 0 次     MOVE 0 次", 16, INK);
        TouchPad pad = new TouchPad();
        LinearLayout.LayoutParams size = wide
            ? new LinearLayout.LayoutParams(0, MATCH_PARENT, 1.1f)
            : new LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f);
        size.setMargins(wide ? dp(10) : 0, wide ? 0 : dp(10), 0, wide ? 0 : dp(10));
        root.addView(pad, size);
        LinearLayout footer = wide ? heading : root;
        position = label(footer, "屏幕坐标   X —     Y —", 16, INK);
        timing = label(footer, "首次移动   — ms", 16, INK);
        Button button = new Button(this);
        button.setText("点击测试   ·   0");
        button.setTextSize(17);
        button.setTextColor(BG);
        button.setTypeface(Typeface.DEFAULT_BOLD);
        button.setGravity(Gravity.CENTER);
        button.setBackground(rounded(GREEN));
        button.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View view) {
                ++taps;
                LocalNotes.record(TouchDemoActivity.this, taps);
                button.setBackground(rounded((taps & 1) == 1 ? BLUE : GREEN));
                button.setText("已点击   ·   " + taps);
            }
        });
        button.setOnLongClickListener(new View.OnLongClickListener() {
            @Override public boolean onLongClick(View view) {
                button.setText("已长按 · 长按不会计入点击");
                android.util.Log.i("TouchLab", "已长按演示按钮");
                return true;
            }
        });
        LinearLayout.LayoutParams buttonSize = new LinearLayout.LayoutParams(MATCH_PARENT, dp(50));
        buttonSize.topMargin = dp(10);
        footer.addView(button, buttonSize);
        setContentView(root);
    }

    private final class TouchPad extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path trace = new Path();
        private float x, y;
        private int gestures, moves, color = BLUE;
        private long downAt, firstMove = -1;
        private boolean pressed;

        TouchPad() {
            super(TouchDemoActivity.this);
            setBackground(rounded(PANEL));
            setClipToOutline(true);
            setContentDescription("按住并拖动，显示手势轨迹");
        }

        @Override public boolean onTouchEvent(MotionEvent event) {
            int action = event.getActionMasked();
            String name;
            switch (action) {
                case MotionEvent.ACTION_DOWN:
                    gestures++;
                    moves = 0;
                    pressed = true;
                    downAt = event.getEventTime();
                    firstMove = -1;
                    trace.rewind();
                    trace.moveTo(event.getX(), event.getY());
                    color = AMBER;
                    name = "DOWN   按下";
                    break;
                case MotionEvent.ACTION_MOVE:
                    if (!pressed) return false;
                    if (firstMove < 0) {
                        long first = event.getHistorySize() > 0
                            ? event.getHistoricalEventTime(0) : event.getEventTime();
                        firstMove = first - downAt;
                    }
                    moves++;
                    for (int i = 0; i < event.getHistorySize(); i++)
                        trace.lineTo(event.getHistoricalX(i), event.getHistoricalY(i));
                    trace.lineTo(event.getX(), event.getY());
                    color = BLUE;
                    name = "MOVE   拖动中";
                    break;
                case MotionEvent.ACTION_UP:
                    pressed = false;
                    trace.lineTo(event.getX(), event.getY());
                    color = GREEN;
                    name = "UP   抬起";
                    break;
                case MotionEvent.ACTION_CANCEL:
                    pressed = false;
                    color = CORAL;
                    name = "CANCEL   取消";
                    break;
                default:
                    return true;
            }
            x = event.getX();
            y = event.getY();
            status.setTextColor(color);
            status.setText(name);
            counts.setText("触摸 " + gestures + " 次     MOVE " + moves + " 次");
            position.setText("屏幕坐标   X " + Math.round(event.getRawX()) + "     Y " + Math.round(event.getRawY()));
            timing.setText("首次移动   " + (firstMove < 0 ? "—" : String.valueOf(firstMove)) + " ms");
            invalidate();
            return true;
        }

        @Override protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            float w = getWidth(), h = getHeight();
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(0xFF364E6E);
            int spacing = dp(22);
            for (int a = spacing / 2; a < w; a += spacing)
                for (int b = spacing / 2; b < h; b += spacing)
                    canvas.drawCircle(a, b, dp(1), paint);
            if (gestures == 0) {
                paint.setColor(BLUE);
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(dp(2));
                canvas.drawCircle(w / 2, h / 2 - dp(18), dp(24), paint);
                paint.setStyle(Paint.Style.FILL);
                canvas.drawCircle(w / 2, h / 2 - dp(18), dp(8), paint);
                paint.setTextAlign(Paint.Align.CENTER);
                paint.setColor(INK);
                paint.setTextSize(dp(16));
                canvas.drawText("按住这里，拖动画出轨迹", w / 2, h / 2 + dp(43), paint);
                return;
            }
            paint.setColor(color);
            paint.setAlpha(85);
            paint.setStrokeWidth(dp(1));
            canvas.drawLine(0, y, w, y, paint);
            canvas.drawLine(x, 0, x, h, paint);
            paint.setAlpha(255);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeJoin(Paint.Join.ROUND);
            paint.setStrokeWidth(dp(4));
            canvas.drawPath(trace, paint);
            canvas.drawCircle(x, y, dp(pressed ? 26 : 16), paint);
            paint.setStyle(Paint.Style.FILL);
            paint.setAlpha(55);
            canvas.drawCircle(x, y, dp(pressed ? 39 : 22), paint);
            paint.setColor(INK);
            canvas.drawCircle(x, y, dp(7), paint);
        }
    }
}
