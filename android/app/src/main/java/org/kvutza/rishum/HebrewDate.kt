package org.kvutza.rishum

import android.icu.text.SimpleDateFormat
import android.icu.util.Calendar
import android.icu.util.HebrewCalendar
import android.icu.util.ULocale
import java.util.Date

/**
 * The Hebrew date for the tablet's own screens (round 13), in the same form as the site's top bar (public/hebrew.mjs,
 * hebrewDate(d, { weekday: true, style: 'short' })): "יום שישי, י׳ כסלו". Android's ICU gives the Hebrew calendar (the
 * month, Adar I and II in a leap year) and the weekday; the day is written in letters with geresh / gershayim (י׳, ט״ו),
 * as the site does. The civil date, as everywhere in the system (not after sunset).
 */
object HebrewDate {
    private val locale = ULocale("he_IL@calendar=hebrew")
    private val letters = listOf(400 to "ת", 300 to "ש", 200 to "ר", 100 to "ק", 90 to "צ", 80 to "פ", 70 to "ע", 60 to "ס", 50 to "נ",
        40 to "מ", 30 to "ל", 20 to "כ", 10 to "י", 9 to "ט", 8 to "ח", 7 to "ז", 6 to "ו", 5 to "ה", 4 to "ד", 3 to "ג", 2 to "ב", 1 to "א")

    /** 7 -> ז׳, 15 -> ט״ו, 30 -> ל׳ */
    fun gematria(n: Int): String {
        var rest = n % 1000
        val out = StringBuilder()
        while (rest > 0) {
            if (rest == 15) { out.append("טו"); break }
            if (rest == 16) { out.append("טז"); break }
            val (v, l) = letters.first { it.first <= rest }
            out.append(l); rest -= v
        }
        val s = out.toString()
        return if (s.length == 1) "$s׳" else s.dropLast(1) + "״" + s.last()
    }

    /** "יום שישי, י׳ כסלו" */
    fun short(at: Date = Date()): String {
        val cal = HebrewCalendar(java.util.TimeZone.getDefault().let { android.icu.util.TimeZone.getTimeZone(it.id) }, locale)
        cal.time = at
        val weekday = SimpleDateFormat("EEEE", locale).apply { calendar = cal }.format(at)
        val month = SimpleDateFormat("MMMM", locale).apply { calendar = cal }.format(at)
        val day = gematria(cal.get(Calendar.DAY_OF_MONTH))
        return "$weekday, $day $month"
    }
}
