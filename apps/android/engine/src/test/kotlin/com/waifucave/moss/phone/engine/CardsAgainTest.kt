package com.waifucave.moss.phone.engine

import org.junit.Assert.assertEquals
import org.junit.Test

/** After events were missed (`Lagged`) the cards are read again from the engine's list: the settled ones go, the new ones are fetched. */
class CardsAgainTest {
    @Test fun aSettledCardGoesANewOneIsFetchedAndOneStillPendingStays() {
        val p = CardsAgain.plan(listOf("card_old", "card_kept"), listOf("card_kept", "card_new", "card_new"))
        assertEquals(listOf("card_old"), p.gone)
        assertEquals(listOf("card_new"), p.fetch)
    }

    @Test fun nothingHeldAndNothingListedChangesNothing() {
        assertEquals(CardsAgain.Plan(emptyList(), emptyList()), CardsAgain.plan(emptyList(), emptyList()))
    }
}
