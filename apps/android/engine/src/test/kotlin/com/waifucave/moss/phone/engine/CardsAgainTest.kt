package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.Card
import org.junit.Assert.assertEquals
import org.junit.Test

/** After events were missed (`Lagged`) the cards are read again from the engine's list: the settled ones go, the new ones are fetched. */
class CardsAgainTest {
    @Test fun aSettledCardGoesANewOneIsFetchedAndOneStillPendingStays() {
        val p = CardsAgain.plan(listOf("card_old", "card_kept"), listOf("card_kept", "card_new", "card_new"))
        assertEquals(listOf("card_old"), p.gone)
        assertEquals(listOf("card_new"), p.fetch)
        assertEquals(listOf("card_kept"), p.again)
    }

    @Test fun aCardWhoseEnvironmentWentOrCameBackIsGivenAgainThoughItsHashIsTheSame() {
        val card = Card("card_kept", "tool", "Laptop", issuedAt = 1, expiresAt = 2, hash = "h", fields = emptyMap(), options = emptyList())
        assertEquals(true, CardsAgain.changed(card, card.copy(away = "Laptop")))
        assertEquals(true, CardsAgain.changed(card.copy(away = "Laptop"), card))
        assertEquals(false, CardsAgain.changed(card, card.copy()))
        assertEquals(true, CardsAgain.changed(null, card))
    }

    @Test fun nothingHeldAndNothingListedChangesNothing() {
        assertEquals(CardsAgain.Plan(emptyList(), emptyList()), CardsAgain.plan(emptyList(), emptyList()))
    }
}
