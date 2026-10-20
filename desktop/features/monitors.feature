Feature: Monitors
  Monitors are added, edited, paused, resumed and deleted from the dashboard. Every change
  goes to the local Worker, and the dashboard shows it at once.

  Background:
    Given a working connection is saved
    And the Worker has no monitors
    And the test sites are working

  Scenario: Adding a monitor
    Given the app has just started
    When I click "Add New Monitor"
    Then the monitor form is open and the interval is "60"
    When I fill in the name "Church site"
    And I fill in the URL "http://127.0.0.1:8789/site/church-site"
    And I add the tag "3rd-party" in "Orange"
    And I save the monitor form
    Then the monitor form closes
    And the list shows "Church site"
    And "Church site" has the tag "3rd-party"
    When the Worker has run its checks 1 times
    And the app has just started
    Then the last heartbeat of "Church site" is green

  Scenario: A bad URL is refused
    Given the app has just started
    When I click "Add New Monitor"
    And I fill in the name "Church site"
    And I fill in the URL "church.example"
    And I save the monitor form
    Then the "url" field shows "Enter a URL that starts with http:// or https://."
    And the monitor form is still open
    And the Worker holds 0 monitors

  Scenario: An empty name is refused
    Given the app has just started
    When I click "Add New Monitor"
    And I fill in the URL "http://127.0.0.1:8789/site/church-site"
    And I save the monitor form
    Then the "name" field shows "Enter a name of 1 to 60 characters."
    And the monitor form is still open
    And the Worker holds 0 monitors

  Scenario: An interval under 60 seconds is refused
    Given the app has just started
    When I click "Add New Monitor"
    And I fill in the name "Church site"
    And I fill in the URL "http://127.0.0.1:8789/site/church-site"
    And I fill in the interval "30"
    And I save the monitor form
    Then the "interval" field shows "Enter a whole number of seconds from 60 to 86400."
    And the monitor form is still open
    And the Worker holds 0 monitors

  Scenario: The 21st monitor is refused
    Given the Worker has 20 monitors
    And the app has just started
    When I click "Add New Monitor"
    And I fill in the name "One too many"
    And I fill in the URL "http://127.0.0.1:8789/site/one-too-many"
    And I save the monitor form
    Then the monitor form shows "Toesig is limited to 20 monitors."
    And the monitor form is still open
    And the Worker holds 20 monitors

  Scenario: Pausing and resuming a monitor
    Given the Worker has the monitors "Church site" and "Giving"
    And the Worker has run its checks 2 times
    And the app has just started
    When I select "Church site"
    And I click the "Pause" button in the details
    Then the details show the status "Paused"
    And the details have the buttons "Resume, Edit, Delete"
    And "Church site" has a "100%" badge that is grey
    When I click the "Resume" button in the details
    Then the details show the status "Pending"
    And the details have the buttons "Pause, Edit, Delete"
    When the Worker has run its checks 1 times
    And the app has just started
    And I select "Church site"
    Then the details show the status "Up"

  Scenario: Editing a monitor
    Given the Worker has the monitors "Church site" and "Giving"
    And the app has just started
    When I select "Church site"
    And I click the "Edit" button in the details
    Then the monitor form is open with the name "Church site" and the URL "http://127.0.0.1:8789/site/church-site"
    When I fill in the name "Church website"
    And I fill in the interval "300"
    And I save the monitor form
    Then the monitor form closes
    And the list shows "Church website, Giving"
    And the details show the name "Church website" and the URL "http://127.0.0.1:8789/site/church-site"
    And the details say "Check every 300 seconds."

  Scenario: Deleting a monitor after confirming
    Given the Worker has the monitors "Church site" and "Giving"
    And the app has just started
    When I select "Giving"
    And I click the "Delete" button in the details
    Then a confirmation asks to delete "Giving"
    When I confirm the delete
    Then the list shows "Church site"
    And the Worker holds 1 monitors

  Scenario: Cancelling a delete keeps the monitor
    Given the Worker has the monitors "Church site" and "Giving"
    And the app has just started
    When I select "Giving"
    And I click the "Delete" button in the details
    Then a confirmation asks to delete "Giving"
    When I cancel the delete
    Then the list shows "Church site, Giving"
    And the details show the name "Giving" and the URL "http://127.0.0.1:8789/site/giving"
    And the Worker holds 2 monitors
