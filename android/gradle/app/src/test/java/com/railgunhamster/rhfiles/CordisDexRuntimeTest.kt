package com.railgunhamster.rhfiles

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

@RunWith(RobolectricTestRunner::class)
class CordisDexRuntimeTest {
    private fun encodeUleb128(value: Int): ByteArray {
        val out = ByteArrayOutputStream()
        var v = value
        do {
            var b = v and 0x7f
            v = v ushr 7
            if (v != 0) b = b or 0x80
            out.write(b)
        } while (v != 0)
        return out.toByteArray()
    }

    private fun buildMinimalDex(descriptors: List<String>): ByteArray {
        val headerSize = 112
        val stringIdsOff = headerSize
        val stringIdsSize = descriptors.size
        val typeIdsOff = stringIdsOff + stringIdsSize * 4
        val typeIdsSize = descriptors.size
        val classDefsOff = typeIdsOff + typeIdsSize * 4
        val classDefsSize = descriptors.size
        val dataOff = classDefsOff + classDefsSize * 32

        val stringData = ByteArrayOutputStream()
        val stringOffsets = IntArray(descriptors.size)
        for (i in descriptors.indices) {
            stringOffsets[i] = dataOff + stringData.size()
            val utf8 = descriptors[i].toByteArray(Charsets.UTF_8)
            stringData.write(encodeUleb128(descriptors[i].length))
            stringData.write(utf8)
            stringData.write(0)
        }
        val totalSize = dataOff + stringData.size()
        val buf = ByteBuffer.allocate(totalSize).order(ByteOrder.LITTLE_ENDIAN)
        buf.put("dex\n035\u0000".toByteArray(Charsets.US_ASCII))
        buf.position(32)
        buf.putInt(totalSize)
        buf.putInt(headerSize)
        buf.putInt(0x12345678)
        buf.position(56)
        buf.putInt(stringIdsSize)
        buf.putInt(stringIdsOff)
        buf.putInt(typeIdsSize)
        buf.putInt(typeIdsOff)
        buf.position(96)
        buf.putInt(classDefsSize)
        buf.putInt(classDefsOff)

        buf.position(stringIdsOff)
        for (off in stringOffsets) buf.putInt(off)

        buf.position(typeIdsOff)
        for (i in descriptors.indices) buf.putInt(i)

        for (i in descriptors.indices) {
            buf.position(classDefsOff + i * 32)
            buf.putInt(i) // class_idx
        }

        buf.position(dataOff)
        buf.put(stringData.toByteArray())
        return buf.array()
    }

    @Test
    fun parsesClassNamesFromSyntheticDex() {
        val dex = buildMinimalDex(
            listOf(
                "Lcom/railgunhamster/rhfiles/SampleFeature;",
                "Lcom/railgunhamster/rhfiles/SampleFeature\$Companion;",
            ),
        )
        val classes = CordisDexRuntime.readDexClassNames(dex)
        assertEquals(
            setOf(
                "com.railgunhamster.rhfiles.SampleFeature",
                "com.railgunhamster.rhfiles.SampleFeature\$Companion",
            ),
            classes,
        )
    }

    @Test
    fun rejectsTruncatedOrCorruptDexBytes() {
        val valid = buildMinimalDex(listOf("Lcom/railgunhamster/rhfiles/SampleFeature;"))

        assertThrows(IllegalArgumentException::class.java) {
            CordisDexRuntime.readDexClassNames(ByteArray(32))
        }
        val badMagic = valid.copyOf()
        badMagic[0] = 'x'.code.toByte()
        assertThrows(IllegalArgumentException::class.java) {
            CordisDexRuntime.readDexClassNames(badMagic)
        }
        val wrongLen = valid.copyOf(valid.size - 1)
        assertThrows(IllegalArgumentException::class.java) {
            CordisDexRuntime.readDexClassNames(wrongLen)
        }
        val badStringOff = valid.copyOf()
        ByteBuffer.wrap(badStringOff).order(ByteOrder.LITTLE_ENDIAN).putInt(112, valid.size + 64)
        assertThrows(IllegalArgumentException::class.java) {
            CordisDexRuntime.readDexClassNames(badStringOff)
        }
    }

    @Test
    fun rejectsMalformedSha256DigestBeforeLoading() {
        val app = RuntimeEnvironment.getApplication()
        val dex = buildMinimalDex(listOf("Lcom/railgunhamster/rhfiles/SampleFeature;"))
        assertThrows(IllegalArgumentException::class.java) {
            CordisDexRuntime.loadClass(
                app,
                "updates",
                AppUpdateServiceDelegate::class.java.name,
                AppUpdateServiceContract::class.java,
                "not-a-sha256-digest",
                dex,
            )
        }
    }
}
