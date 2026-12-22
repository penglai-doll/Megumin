package dev.megumin.localnotes;
import android.content.Context;
import android.database.sqlite.SQLiteDatabase;
import android.util.Log;
import java.io.FileOutputStream;

/** Offline test fixture, with separate code in classes2.dex. */
public final class LocalNotes {
    static void seed(Context c) {
        try (SQLiteDatabase db = c.openOrCreateDatabase("lab.db", 0, null)) {
            db.execSQL("CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, title TEXT, score INTEGER, detail TEXT)");
            db.execSQL("CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY, title TEXT)");
            db.beginTransaction();
            try {
                for (int i = 1; i <= 105; i++) {
                    db.execSQL("INSERT OR IGNORE INTO notes VALUES (?,?,?,?)",
                        new Object[] { i, i==1 ? "起点" : i==2 ? "蓝色轨迹" : "笔记 "+i, i*3, i==1 ? null : "本地, 测试" });
                }
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
        }
        record(c,0);
    }
    static void record(Context c,int n) {
        c.getSharedPreferences("settings",0).edit().putString("theme","海蓝").putInt("taps",n).putBoolean("offline",true).commit();
        try (FileOutputStream out = c.openFileOutput("welcome.txt", 0)) {
            out.write(("只保存在本机的演示笔记 · 点击次数 "+n).getBytes("UTF-8"));
        } catch (java.io.IOException ex) { Log.e("TouchLab","演示文件未写入"); }
        Log.i("TouchLab", "本地笔记已就绪 · 点击次数 "+n);
    }
}
