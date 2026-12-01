# Build the Herdr factory independently

Status: accepted.

The previous design required a shared engine for the existing factory and Herdr. The new Windows factory has its own implementation so compatibility work cannot preserve unwanted approval machinery or dictate its execution model. Reuse useful personas, rules and portable logic selectively, while preserving the existing factory separately. This accepts possible duplication in exchange for simpler ownership and faster delivery.
