Pod::Spec.new do |s|
  s.name = 'NymTor'
  s.version = '1.0.0'
  s.summary = 'Tor for Nymchat, using a prebuilt Arti library.'
  s.homepage = 'https://nymchat.app'
  s.license = { :type => 'AGPL-3.0', :file => '../../LICENSE' }
  s.author = '21 Million LLC'
  s.source = { :path => '.' }
  s.source_files = 'Classes/**/*.swift'
  s.vendored_frameworks = 'Frameworks/arti.xcframework'
  s.libraries = 'resolv', 'z', 'sqlite3'
  s.platform = :ios, '15.5'
  s.swift_version = '5.0'
  s.dependency 'Flutter'
end
