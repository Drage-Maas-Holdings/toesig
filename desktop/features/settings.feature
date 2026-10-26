Feature: Settings
  Settings holds the connection to the Worker and the look of the app. The key is
  kept in the system credential store, and an end-to-end build keeps it in a file in
  the temporary data folder. A saved connection is checked against the local Worker.

  Background:
    Given no connection is saved
    And the app has just started

  Scenario: First start opens Settings
    Then the Settings screen is open
    And the Worker URL and API key fields are empty
    And the Dashboard button is not the current page

  Scenario: Saving a working connection
    When I save the connection with the local Worker and the key "e2e-key"
    Then Settings shows "Connected"
    And the key is in the credential store and nowhere in the settings file or the page

  Scenario: The Worker cannot be reached
    When I save the connection with the Worker URL "http://127.0.0.1:9" and the key "e2e-key"
    Then Settings says "The Worker could not be reached"
    And Settings does not show "Connected"

  Scenario: The Worker rejects the key
    When I save the connection with the local Worker and the key "wrong-key"
    Then Settings says "The Worker rejected the API key"
    And Settings does not show "Connected"

  Scenario: Choosing a theme
    When I open Settings
    Then the theme selector offers "Light, Dark" with "Dark" chosen
    When I choose the "Light" theme
    Then the app uses the "Light" theme
    And the window background is "#fafafb"
    When I choose the "Dark" theme
    Then the app uses the "Dark" theme
    And the window background is "#1e1e1e"

  Scenario: Choosing an accent colour
    When I open Settings
    Then the accent swatches are "Blue, Teal, Green, Yellow, Orange, Red, Pink, Purple, Slate" with "Blue" chosen
    When I choose the "Purple" accent
    Then the accent colour is "#9141ac"
    And the chosen theme button uses the accent colour

  Scenario: Choices survive a restart
    Given a working connection is saved
    And the app has just started
    When I open Settings
    And I choose the "Light" theme
    And I choose the "Teal" accent
    And the app restarts
    Then the app uses the "Light" theme
    And the accent colour is "#2190a4"
    And the Dashboard screen is open
    When I open Settings
    Then the Worker URL field shows the local Worker
    And Settings shows "Connected"
    And the theme selector offers "Light, Dark" with "Light" chosen
    And the accent swatches are "Blue, Teal, Green, Yellow, Orange, Red, Pink, Purple, Slate" with "Teal" chosen
