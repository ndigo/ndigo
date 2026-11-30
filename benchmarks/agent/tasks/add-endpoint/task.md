# Add an order lookup endpoint

This is a small Ndigo app. It currently lists every order at `GET /orders`.

Add a `GET /orders/{id}` endpoint that returns the matching order from the
store, and a not-found response when the id is unknown. Add tests covering
both cases, then run the project's checks the way this project usually does
and leave them green.
