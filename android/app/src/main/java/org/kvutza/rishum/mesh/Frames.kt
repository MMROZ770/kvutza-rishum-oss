package org.kvutza.rishum.mesh

import java.io.ByteArrayOutputStream

/**
 * A message over GATT is cut into frames that fit one write or one indication (MTU − 3 bytes; at most 512). Each frame has a 3-byte
 * header: the message number (one byte, it wraps), then the frame number (15 bits) with the top bit set on the last frame. GATT
 * delivers the frames of one direction in order and reliably (writes with a response, indications), so a gap or another message in
 * the middle is a broken link. A message is at most MAX_MESSAGE bytes (the plan, 2.5). Pure (JVM tests).
 */
object Frames {
    const val HEADER = 3
    const val MAX_MESSAGE = 64 * 1024
    const val MAX_FRAME = 512

    /** the payload bytes per frame for a negotiated MTU (23 at least, the BLE default) */
    fun payloadFor(mtu: Int): Int = (minOf(mtu - 3, MAX_FRAME) - HEADER).coerceAtLeast(1)

    fun split(msgId: Int, data: ByteArray, payload: Int): List<ByteArray> {
        require(data.size <= MAX_MESSAGE) { "message too large" }
        require(payload >= 1)
        val count = maxOf(1, (data.size + payload - 1) / payload)
        return (0 until count).map { seq ->
            val from = seq * payload
            val to = minOf(data.size, from + payload)
            val last = seq == count - 1
            val hi = (seq shr 8) and 0x7F or (if (last) 0x80 else 0)
            byteArrayOf((msgId and 0xFF).toByte(), hi.toByte(), (seq and 0xFF).toByte()) + data.copyOfRange(from, to)
        }
    }

    class BrokenLink(message: String) : Exception(message)

    /** puts frames back together, one message at a time */
    class Reassembler(private val maxMessage: Int = MAX_MESSAGE) {
        private var msgId = -1
        private var nextSeq = 0
        private val buf = ByteArrayOutputStream()

        /** a complete message, or null while more frames are due; BrokenLink on a gap, a mixed message or a message too large */
        fun push(frame: ByteArray): ByteArray? {
            if (frame.size < HEADER) throw BrokenLink("short frame")
            val id = frame[0].toInt() and 0xFF
            val hi = frame[1].toInt() and 0xFF
            val seq = ((hi and 0x7F) shl 8) or (frame[2].toInt() and 0xFF)
            val last = hi and 0x80 != 0
            if (seq == 0) {
                if (msgId != -1) throw BrokenLink("a new message before the last one ended")
                msgId = id; nextSeq = 0; buf.reset()
            } else if (id != msgId || seq != nextSeq) throw BrokenLink("frame out of order")
            buf.write(frame, HEADER, frame.size - HEADER)
            if (buf.size() > maxMessage) throw BrokenLink("message too large")
            nextSeq = seq + 1
            if (!last) return null
            msgId = -1
            return buf.toByteArray().also { buf.reset() }
        }
    }
}
