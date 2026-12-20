# frozen_string_literal: true

require_relative 'android'

driver = start_android_driver
begin
  driver.manage.timeouts.implicit_wait = 5
  app = {appId: 'dev.example.simcheck'}
  state = -> { driver.execute_script('mobile: queryAppState', app) }
  raise 'App is not installed' unless driver.execute_script('mobile: isAppInstalled', app) == true
  raise 'App is not in the foreground' unless state.call == 4

  editor = driver.find_element(:id, 'editor')
  raise 'Unexpected activity' unless driver.current_activity == '.MainActivity'
  raise 'Unexpected package' unless driver.current_package == app[:appId]
  raise 'Editor unavailable' unless editor.displayed? && editor.enabled?
  list = driver.find_element(:id, 'list')
  raise 'List is not scrollable' unless list.attribute('scrollable') == 'true'
  source = driver.page_source
  File.write(ENV['COMPOSE_SOURCE'], source) if ENV['COMPOSE_SOURCE']
  raise 'Missing editor in source' unless source.include?('resource-id="editor"')

  driver.find_element(:id, 'row0')
  rect = list.rect
  x = rect.x + rect.width / 2
  wait = Selenium::WebDriver::Wait.new(timeout: 5)
  check_pinch = ->(direction) { wait.until { driver.find_element(:id, 'status').text == "Pinch #{direction}" } }
  driver.execute_script('mobile: pinchOpenGesture', {elementId: list.id, percent: 0.6})
  check_pinch.call('open')
  area = {left: rect.x, top: rect.y, width: rect.width, height: rect.height}
  driver.execute_script('mobile: pinchCloseGesture', area.merge(percent: 0.6, speed: 900))
  check_pinch.call('close')

  y = rect.y + rect.height / 2
  fingers = [-1, 1].map do |side|
    touch = Selenium::WebDriver::Interactions.pointer(:touch, name: "finger#{side}")
    touch.create_pointer_move(duration: 0, x: x + side * 60, y: y, origin: :viewport)
    touch.create_pointer_down(:left)
    touch.create_pointer_move(duration: 0.4, x: x + side * 240, y: y, origin: :viewport)
    touch.create_pointer_up(:left)
    touch
  end
  driver.action(devices: fingers).perform
  check_pinch.call('open')
  puts 'PASS mobile and W3C pinch gestures'

  finger = Selenium::WebDriver::Interactions.pointer(:touch, name: 'finger')
  finger.create_pointer_move(duration: 0, x: x, y: rect.y + rect.height * 9 / 10, origin: :viewport)
  finger.create_pointer_down(:left)
  finger.create_pointer_move(duration: 0.55, x: x, y: rect.y + rect.height / 4, origin: :viewport)
  finger.create_pointer_up(:left)
  driver.action(devices: [finger]).perform
  driver.find_element(:id, 'row9')

  editor.click
  editor.send_keys('Hello 日本語')
  wait.until { editor.text == 'Hello 日本語' }
  keyboard_shown = -> { driver.execute_script('mobile: isKeyboardShown') }
  wait.until { keyboard_shown.call == true }
  driver.execute_script('mobile: hideKeyboard')
  wait.until { keyboard_shown.call == false }
  raise 'Dismissal changed the input' unless editor.text == 'Hello 日本語'
  raise 'Dismissal left the activity' unless driver.current_activity == '.MainActivity'
  puts 'PASS mobile keyboard visibility and dismissal'

  driver.find_element(:accessibility_id, 'Send').click
  result = driver.find_element(:xpath, '//*[@resource-id="status" and starts-with(@text,"Sent:")]')
  status = result.text
  raise "Unexpected status: #{status}" unless status == 'Sent: Hello 日本語'

  editor.clear
  wait.until { editor.text.empty? }
  puts status

  # Appium application states: 1 = installed but stopped, 4 = foreground.
  driver.execute_script('mobile: terminateApp', app)
  wait.until { state.call == 1 }
  driver.execute_script('mobile: activateApp', app)
  wait.until { state.call == 4 }
  raise 'Editor unavailable after relaunch' unless driver.find_element(:id, 'editor').displayed?
  puts 'PASS mobile app installation, termination and reactivation'
ensure
  driver.quit
end
