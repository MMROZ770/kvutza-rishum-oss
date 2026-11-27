package org.kvutza.rishum.mesh

import org.json.JSONObject

/** What the mesh is doing now, for the notification, the page's indicator and the details window. Pure (JVM tests). */
data class MeshState(
    val enabled: Boolean = false,
    /** on | off | unsupported | no-permission */
    val bluetooth: String = "unsupported",
    val radio: Boolean = false,
    val scanning: Boolean = false,
    /** the end of the window the phone is in (it searches until then), or null */
    val windowEnd: Long? = null,
    val nextWindow: Long? = null,
    val paused: Boolean = false,
    val nearby: Int = 0,
    val connected: Int = 0,
    val holding: Int = 0,
    val origins: Int = 0,
    val ownOffered: Int = 0,
    val internet: Boolean = false,
    val lastSentCount: Int = 0,
    val lastSentAt: Long = 0,
    val member: Boolean = false,
    /** exact alarms allowed: the search starts by itself before every seder */
    val alarms: Boolean = true,
    val service: Boolean = false,
) {
    fun toJson(): JSONObject = JSONObject().put("on", enabled).put("bluetooth", bluetooth).put("searching", radio).put("scanning", scanning)
        .put("until", windowEnd ?: JSONObject.NULL).put("next", nextWindow ?: JSONObject.NULL).put("paused", paused)
        .put("nearby", nearby).put("connected", connected).put("holding", holding).put("origins", origins).put("own", ownOffered)
        .put("internet", internet).put("member", member).put("alarms", alarms)
        .put("lastSent", if (lastSentCount > 0) JSONObject().put("count", lastSentCount).put("at", lastSentAt) else JSONObject.NULL)
}

/**
 * The texts the staff see about the mesh (Hebrew; the plan's examples, final wording for the user's approval). Pure (JVM tests).
 * The notification shows them only while its service runs: in a search window, or while marks wait (then the page's own text stays
 * the title, and the mesh's short line goes under the app's name).
 */
object MeshText {
    enum class Action { BLUETOOTH, PAUSE }
    data class Note(val title: String, val text: String, val short: String, val action: Action?) {
        val key: String get() = "$title|$text|$short|$action"
    }

    const val SENT_SHOWN_MS = 5 * 60_000L
    const val ACTION_PAUSE = "עצירה עד הסדר הבא"
    const val ACTION_BLUETOOTH = "הדלקת בלוטוס"

    /**
     * A day in the week ahead, without a Gregorian date (CLAUDE.md, section 3: the screens show none): "היום", "מחר", "ביום שני",
     * "בשבת". The windows reach a week ahead at most, so the day's name is enough.
     */
    fun dayWord(day: java.time.LocalDate, today: java.time.LocalDate): String = when (day) {
        today -> "היום"
        today.plusDays(1) -> "מחר"
        else -> when (day.dayOfWeek) {
            java.time.DayOfWeek.SUNDAY -> "ביום ראשון"
            java.time.DayOfWeek.MONDAY -> "ביום שני"
            java.time.DayOfWeek.TUESDAY -> "ביום שלישי"
            java.time.DayOfWeek.WEDNESDAY -> "ביום רביעי"
            java.time.DayOfWeek.THURSDAY -> "ביום חמישי"
            java.time.DayOfWeek.FRIDAY -> "ביום שישי"
            else -> "בשבת"
        }
    }

    fun marks(n: Int) = if (n == 1) "רישום אחד" else "$n רישומים"
    fun fromDevices(n: Int) = if (n == 1) "ממכשיר אחד" else "מ־$n מכשירים"
    fun connectedTo(n: Int) = if (n == 1) "מחובר למכשיר אחד" else "מחובר ל־$n מכשירים"

    /** time: the clock time of a moment on this phone ("13:15") */
    fun note(s: MeshState, now: Long, time: (Long) -> String): Note? {
        if (!s.enabled || s.paused || s.bluetooth == "unsupported") return null
        // the button that stops the search: only while the search runs for a window (that is when the service runs for it)
        val pause = if (s.windowEnd != null && s.service) Action.PAUSE else null
        return when {
            s.bluetooth == "no-permission" ->
                Note("אין הרשאה למכשירים בקרבת מקום", "לא נאספים רישומים בבלוטוס. אפשר לתת הרשאה באפליקציה.", "אין הרשאת בלוטוס", null)
            s.bluetooth == "off" -> Note("הבלוטוס כבוי", "לא נאספים רישומים ממכשירים בקרבת מקום", "הבלוטוס כבוי", Action.BLUETOOTH)
            s.lastSentCount > 0 && now - s.lastSentAt in 0..SENT_SHOWN_MS ->
                Note("נשלחו ${marks(s.lastSentCount)} לשרת", if (s.holding > 0) "הקבלות הוחזרו · נושא עוד ${marks(s.holding)}" else "הקבלות הוחזרו",
                    "נשלחו ${s.lastSentCount}, הקבלות הוחזרו", pause)
            s.holding > 0 -> Note("נושא ${marks(s.holding)} ${fromDevices(s.origins.coerceAtLeast(1))}",
                if (s.internet) "נשלחים לשרת" else "יישלחו כשיהיה חיבור", "נושא ${marks(s.holding)}", pause)
            s.connected > 0 -> Note(connectedTo(s.connected), "מעביר רישומים בבלוטוס", connectedTo(s.connected), pause)
            s.radio -> Note("מחפש מכשירים בקרבת מקום", s.windowEnd?.let { "עד ${time(it)}" } ?: "כל עוד האפליקציה פתוחה", "מחפש מכשירים", pause)
            else -> null
        }
    }

    /** the details window's lines (MeshPanel, the phone): what goes on, then what is missing, each a line */
    fun panel(s: MeshState, now: Long, time: (Long) -> String, day: (Long) -> String): List<String> {
        val out = ArrayList<String>()
        when (s.bluetooth) {
            "unsupported" -> { out += "בטלפון הזה אין בלוטוס שמתאים לרשת. האפליקציה עובדת כרגיל, בלי להעביר רישומים בבלוטוס."; return out }
            "off" -> out += "הבלוטוס כבוי, ולכן לא נאספים רישומים ממכשירים בקרבת מקום."
            "no-permission" -> out += "כדי לאסוף רישומים ממכשירים בקרבת מקום ולהעביר אותם לשרת, צריך לתת לאפליקציה הרשאה ל\"מכשירים בקרבת מקום\"."
        }
        when {
            s.paused -> out += "החיפוש הופסק עד הסדר הבא" + (s.nextWindow?.let { " (${day(it)} ב־${time(it)})" } ?: "") + "."
            s.radio && s.windowEnd != null -> out += "מחפש מכשירים בקרבת מקום עד ${time(s.windowEnd)}."
            s.radio -> out += "מחפש מכשירים בקרבת מקום כל עוד האפליקציה פתוחה."
            s.nextWindow != null && s.bluetooth == "on" -> out += "החיפוש הבא: ${day(s.nextWindow)} ב־${time(s.nextWindow)}, 15 דקות לפני הסדר."
        }
        if (s.radio && !s.scanning) out += "הטלפון רק מפרסם את עצמו עכשיו, ומכשירים אחרים מתחברים אליו."
        if (s.connected > 0) out += connectedTo(s.connected) + "."
        else if (s.radio && s.nearby > 0) out += if (s.nearby == 1) "מכשיר אחד בקרבת מקום." else "${s.nearby} מכשירים בקרבת מקום."
        if (s.holding > 0) out += "נושא ${marks(s.holding)} ${fromDevices(s.origins.coerceAtLeast(1))}. " + if (s.internet) "הם נשלחים לשרת." else "הם יישלחו כשיהיה חיבור."
        if (s.ownOffered > 0) out += "${marks(s.ownOffered)} שלך ממתינים, ומוצעים גם למכשירים בקרבת מקום."
        if (s.lastSentCount > 0 && now - s.lastSentAt in 0..24 * 60 * 60_000L) out += "נשלחו לשרת ${marks(s.lastSentCount)} ב־${time(s.lastSentAt)}, והקבלות הוחזרו."
        if (!s.member && s.bluetooth == "on") out += "אף אחד לא נכנס בטלפון הזה: הוא מעביר לשרת רק רישומים של מכשירים מאושרים, ולא רואה את התוכן שלהם."
        if (!s.alarms && s.bluetooth != "unsupported") out += "כדי שהחיפוש יתחיל לבד לפני כל סדר, צריך להפעיל \"שעונים מעוררים ותזכורות\" לאפליקציה."
        return out
    }
}
